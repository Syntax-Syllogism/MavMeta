import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [svelte()],
  resolve: {
    conditions: ["browser"],
  },
  test: {
    environment: "jsdom",
    // Node 25+ defines a disabled global localStorage that would shadow jsdom's.
    execArgv: ["--no-experimental-webstorage"],
    globals: true,
    testTimeout: 30000,
    maxWorkers: 4,
    minWorkers: 1,
    setupFiles: "./src/test/setup.ts",
    include: ["src/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
    },
  },
});
