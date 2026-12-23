import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The repository AGENTS.md is the only agent rules file. Without this,
  // `next dev` writes another one into apps/web.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Shared packages ship TypeScript source.
  transpilePackages: ["@reelchemy/edl", "@reelchemy/remotion"],
};

export default nextConfig;
