import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `npm run demo` builds into its own folder so it can run next to `npm run dev`.
  ...(process.env.AGENT_DASHBOARD_DIST_DIR ? { distDir: process.env.AGENT_DASHBOARD_DIST_DIR } : {}),
  async headers() {
    // No other page may frame the dashboard: it can manage sandboxes.
    return [{ source: "/", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] }];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    // Set by bin/cli.mjs when the app is built outside its node_modules (npx).
    ...(process.env.AGENT_DASHBOARD_TURBO_ROOT ? { root: process.env.AGENT_DASHBOARD_TURBO_ROOT } : {}),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
