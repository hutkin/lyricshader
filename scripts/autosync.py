#!/usr/bin/env python3
"""
Forced-align known lyrics to an mp3 and write a .lrc.

Transcribes the audio locally with word-level timestamps (faster-whisper --
no API key, nothing leaves this machine), then aligns your actual lyric lines
against that transcript by matching words forward through the song. ASR text
itself is discarded; only its timestamps matter, so it's fine if Whisper
mishears a word here and there.

Usage:
    .venv/bin/python scripts/autosync.py song.mp3 lyrics.txt [-o song.lrc] [--model small]

lyrics.txt: one lyric line per line, plain text (no timestamps).
"""

import argparse
import re
import sys
from pathlib import Path


def normalize(word: str) -> str:
    return re.sub(r"[^\w']+", "", word.lower())


def format_lrc_time(t: float) -> str:
    m = int(t // 60)
    s = t - m * 60
    return f"{m:02d}:{s:05.2f}"


def transcribe_words(mp3_path: str, model_size: str, language: str | None):
    from faster_whisper import WhisperModel

    print(f"loading whisper model '{model_size}' (first run downloads it, ~cached after)...", file=sys.stderr)
    model = WhisperModel(model_size, device="cpu", compute_type="int8")

    print("transcribing... (a few minutes for a full song on CPU)", file=sys.stderr)
    segments, _ = model.transcribe(mp3_path, word_timestamps=True, language=language)

    words = []
    for seg in segments:
        for w in seg.words:
            norm = normalize(w.word)
            if norm:
                words.append((norm, w.start))
    return words


def align_lyrics(lines: list[str], asr_words: list[tuple[str, float]], horizon: int = 90):
    """Walk the lyric lines forward through the ASR word stream, matching each
    line to the best-scoring window of ASR words at or after the current cursor.
    Lines that can't be matched (instrumental ad-libs, ASR dropouts, etc.) get
    their timestamp interpolated between their nearest matched neighbors."""
    tokenized = [[normalize(w) for w in line.split() if normalize(w)] for line in lines]

    raw_times: list[float | None] = [None] * len(lines)
    cursor = 0
    for i, words in enumerate(tokenized):
        if not words:
            continue
        best_score = 0
        best_start = None
        for s in range(cursor, min(cursor + horizon, len(asr_words))):
            score = sum(
                1
                for j, w in enumerate(words)
                if s + j < len(asr_words) and asr_words[s + j][0] == w
            )
            if score > best_score:
                best_score = score
                best_start = s
        if best_start is not None and best_score > 0:
            raw_times[i] = asr_words[best_start][1]
            cursor = best_start + max(1, len(words))

    # fill unmatched lines by interpolating between resolved neighbors
    n = len(raw_times)
    i = 0
    while i < n:
        if raw_times[i] is not None:
            i += 1
            continue
        j = i
        while j < n and raw_times[j] is None:
            j += 1
        prev_t = raw_times[i - 1] if i > 0 else 0.0
        next_t = raw_times[j] if j < n else prev_t + (j - i + 1) * 2.5
        span = j - i + 1
        for k in range(i, j):
            raw_times[k] = prev_t + (next_t - prev_t) * ((k - i + 1) / (span + 1))
        i = j

    return [t if t is not None else 0.0 for t in raw_times]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("mp3", help="path to the song")
    parser.add_argument("lyrics", help="path to a plain-text lyrics file, one line per line")
    parser.add_argument("-o", "--output", help="output .lrc path (default: alongside the mp3)")
    parser.add_argument("--model", default="small", help="whisper model size (tiny/base/small/medium), default small")
    parser.add_argument("--language", default=None, help="ISO language code, e.g. en (default: auto-detect)")
    args = parser.parse_args()

    mp3_path = Path(args.mp3)
    lyrics_path = Path(args.lyrics)
    if not mp3_path.exists():
        sys.exit(f"no such file: {mp3_path}")
    if not lyrics_path.exists():
        sys.exit(f"no such file: {lyrics_path}")

    lines = [l.strip() for l in lyrics_path.read_text().splitlines() if l.strip()]
    if not lines:
        sys.exit("lyrics file is empty")

    asr_words = transcribe_words(str(mp3_path), args.model, args.language)
    if not asr_words:
        sys.exit("whisper returned no words -- is the mp3 valid / does it have audible vocals?")

    times = align_lyrics(lines, asr_words)

    out_path = Path(args.output) if args.output else mp3_path.with_suffix(".lrc")
    lrc = "\n".join(f"[{format_lrc_time(t)}]{line}" for t, line in zip(times, lines))
    out_path.write_text(lrc + "\n")
    print(f"wrote {out_path} -- drag it onto the running app to load it", file=sys.stderr)


if __name__ == "__main__":
    main()
