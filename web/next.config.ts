import type { NextConfig } from "next";

// When AGENT_API_URL is set, this deployment holds no keys: the agent runs on
// another host and /api/tick is forwarded there. The agent host leaves it unset.
const agentApi = process.env.AGENT_API_URL?.replace(/\/$/, "");
const isAgentHost = process.env.AGENT_HOST === "1";

const nextConfig: NextConfig = {
  // The agent host runs the standalone server build; Vercel uses the default output.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  cacheComponents: true,
  partialPrefetching: true,
  async rewrites() {
    if (!agentApi || isAgentHost) return { beforeFiles: [], afterFiles: [], fallback: [] };
    return {
      beforeFiles: [{ source: "/api/tick", destination: `${agentApi}/api/tick` }],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
