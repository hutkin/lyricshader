import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 3500,
    strictPort: true,
    // Song Library's auto-sync calls hit /api/sync; forwarded to the local
    // sync-server (server/sync-server.mjs, started alongside vite by `npm run vj`)
    // so the browser only ever talks to one origin.
    proxy: {
      "/api": {
        target: "http://localhost:3501",
        changeOrigin: true,
      },
    },
  },
});
