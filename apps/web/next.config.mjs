/** @type {import('next').NextConfig} */
const nextConfig = {
  // @attcos/ui ships raw TypeScript through the workspace junction; compile it.
  transpilePackages: ["@attcos/ui"],
  // Audit 2026-11-29 M27: baseline security headers on the public landing.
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
