import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@engine": path.resolve(__dirname, "../bargain-finder/src/lib") } },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 30_000 },
});
