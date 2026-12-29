import type { NextConfig } from "next";

// The browser always talks to the API through this origin (/api/*), so the refresh-token
// cookie is first-party and no CORS is needed. Baked in at build time.
const apiUrl = process.env.API_INTERNAL_URL ?? "http://localhost:8100";

// NEXT_PUBLIC_DEMO=1 builds the static, backend-free demo for GitHub Pages (see src/demo).
// Nothing below changes the normal build.
const demo = process.env.NEXT_PUBLIC_DEMO === "1";
const demoBasePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "/data-catalog-platform";

const nextConfig: NextConfig = {
  output: demo ? "export" : "standalone",
  poweredByHeader: false,
  devIndicators: false,
  // Inlined as constants in both builds so the bundler drops the demo code from the normal one.
  env: { NEXT_PUBLIC_DEMO: demo ? "1" : "0", NEXT_PUBLIC_BASE_PATH: demo ? demoBasePath : "" },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  ...(demo
    ? {
        basePath: demoBasePath,
        trailingSlash: true,
        images: { unoptimized: true },
      }
    : {
        async rewrites() {
          return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
        },
      }),
};

export default nextConfig;
