/** @type {import('next').NextConfig} */
const nextConfig = {
  // Emit a self-contained server bundle for the production Docker image.
  output: "standalone",
  // @attcos/core and @attcos/ui ship raw TypeScript through workspace junctions.
  transpilePackages: ["@attcos/core", "@attcos/ui"],
  // The public landing moved to apps/web (PRD 20A); the dashboard service
  // root goes straight to the tenant dashboard.
  async redirects() {
    return [{ source: "/", destination: "/dashboard", permanent: false }];
  },
  // Audit 2026-11-29 M27: baseline security headers - the session-carrying
  // dashboard must not be framable (clickjacking on approve/send/delete).
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
