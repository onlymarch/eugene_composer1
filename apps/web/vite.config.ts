import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// base "./": GitHub Pages 같은 하위 경로에서도 동작하도록 상대 경로로 빌드한다.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { target: "es2022", chunkSizeWarningLimit: 20000 },
});
