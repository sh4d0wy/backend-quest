import { existsSync } from "node:fs";
import type { NextConfig } from "next";

// The repo-root .env (shared with docker-compose and drizzle-kit); Next only reads .env files in web/.
if (existsSync("../.env")) process.loadEnvFile("../.env");

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // judge ships TypeScript source (judge/src/index.ts).
  transpilePackages: ["judge"],
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
