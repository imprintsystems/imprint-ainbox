import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // The engine's tests cover automatic drafts; the hosted default is off (config.ts, autoDrafts).
  test: { environment: "node", env: { IMPRINT_AUTO_DRAFTS: "true" } },
});
