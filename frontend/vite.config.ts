import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Static build, relative assets so it can be hosted on GitHub Pages/Vercel.
export default defineConfig({
  plugins: [react()],
  base: "./",
});
