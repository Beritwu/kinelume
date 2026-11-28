import { defineConfig } from "vitest/config";

// The real-Blender integration suite snapshots the `motion-blender-*` temp
// directory set, so test files in this package must not run concurrently.
export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
  },
});
