import { defineConfig } from "vite";

export default defineConfig({
  // Relative, so the build works in any folder of a site, such as GitHub Pages
  base: "./",
  // Browsers keep the saved library per address, so the port must never drift.
  server: { port: 5174, strictPort: true },
});
