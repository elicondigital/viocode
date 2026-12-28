import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@viocode/core": path.resolve("packages/core/src/index.ts"),
      "@viocode/db": path.resolve("packages/db/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["packages/*/test/**/*.test.ts", "apps/server/test/**/*.test.ts", "apps/web/test/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
