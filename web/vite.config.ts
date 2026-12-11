import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `pnpm dev` talks to the backend on :3000 (`pnpm dev` in backend, no sign-in there).
const gateway = process.env.BACKEND_URL ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: 5180, proxy: { "/api": gateway, "/auth": gateway, "/me": gateway, "/mcp": gateway } },
  build: { outDir: "dist", sourcemap: true },
});
