/** @type {import('next').NextConfig} */
const nextConfig = {
  // Self-contained server bundle for the production Docker image.
  output: "standalone",
  // @attcos/core ships raw TypeScript through the workspace junction; compile it.
  transpilePackages: ["@attcos/core"],
};

export default nextConfig;
