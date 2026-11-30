import type { NextConfig } from "next";
const noindex = [
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "Cache-Control", value: "private, no-store" },
  { key: "Referrer-Policy", value: "no-referrer" },
];
const config: NextConfig = {
  outputFileTracingIncludes: {
    "/prompts": ["./content/prompts/index.html"],
    "/app/prompts/route": ["./content/prompts/index.html"],
  },
  async headers() {
    return [
      { source: "/admin", headers: noindex },
      { source: "/admin/:path*", headers: noindex },
      { source: "/api/admin/:path*", headers: noindex },
      { source: "/api/cron/:path*", headers: noindex },
      { source: "/api/resend/:path*", headers: noindex },
      { source: "/prompts", headers: noindex },
      { source: "/prompts/:path*", headers: noindex },
      { source: "/api/prompts/:path*", headers: noindex },
    ];
  },
};
export default config;
