import { defineConfig } from "vitest/config";

// Each test starts a Docker container; TLE cases take several seconds.
export default defineConfig({ test: { testTimeout: 60_000 } });
