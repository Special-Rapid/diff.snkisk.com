import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  publicDir: mode === "isolated" ? false : "public",
  plugins: [svelte()],
  build: { assetsInlineLimit: 0 },
}));
