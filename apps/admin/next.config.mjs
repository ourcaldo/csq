/** @type {import('next').NextConfig} */
const nextConfig = {
  // @csq/core and @csq/ui ship raw TypeScript through workspace junctions.
  transpilePackages: ["@csq/core", "@csq/ui"],
  // Audit 2026-11-29 M27: baseline security headers - the operator console
  // must not be framable (clickjacking on suspend/delete/disconnect).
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
