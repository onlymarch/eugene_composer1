import { defineConfig } from "vite";
export default defineConfig({
  build: { target: "es2022", chunkSizeWarningLimit: 20000 },
  worker: { format: "es" },
});
