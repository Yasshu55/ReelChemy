import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

const repoRoot = path.resolve(import.meta.dirname, "../..");

// One root .env.local serves every process. Each validates only its own
// settings, and variables already set in the shell win.
const envFile = path.join(repoRoot, ".env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The repository AGENTS.md is the only agent rules file. Without these,
  // `next dev` writes another one into apps/web.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Stops Next.js from picking a lockfile in a parent folder as the root.
  turbopack: {
    root: repoRoot,
    resolveAlias: { "@vercel/oidc": "./src/lib/llm/no-vercel.ts" },
  },
  outputFileTracingRoot: repoRoot,
  // Shared packages ship TypeScript source.
  transpilePackages: ["@reelchemy/editorial", "@reelchemy/edl", "@reelchemy/remotion"],
};

export default nextConfig;
