import type { CropFraction } from "../ui/FrameGuide";

/**
 * Wraps a display-capture MediaStream's video track through an offscreen canvas that
 * crops+scales it to a fixed output resolution, redrawn every frame. Shared by Recorder
 * (crops only when the frame guide is on, to whatever it's showing) and Exporter (always
 * crops, to a guaranteed YouTube-standard 1920x1080/1080x1920 regardless of the guide),
 * so the two capture paths can't quietly drift apart.
 *
 * Returns the cropped track plus a `stop()` that tears down the video element, canvas
 * stream, and rAF loop this created -- the caller owns when that happens.
 */
export async function buildCroppedVideoTrack(
  displayStream: MediaStream,
  crop: CropFraction,
  width: number,
  height: number,
): Promise<{ track: MediaStreamTrack; stop: () => void }> {
  const video = document.createElement("video");
  video.srcObject = displayStream;
  video.muted = true;
  await video.play();

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable for crop");

  let raf: number | null = null;
  const draw = () => {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw && vh) {
      ctx.drawImage(video, crop.x * vw, crop.y * vh, crop.w * vw, crop.h * vh, 0, 0, width, height);
    }
    raf = requestAnimationFrame(draw);
  };
  draw();

  const canvasStream = canvas.captureStream(30);
  const track = canvasStream.getVideoTracks()[0];
  const stop = () => {
    if (raf !== null) cancelAnimationFrame(raf);
    canvasStream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  return { track, stop };
}
