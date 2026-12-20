/** @type {import('next').NextConfig} */
const nextConfig = {
  // @attcos/core ships raw TypeScript through the workspace junction; compile it.
  transpilePackages: ["@attcos/core"],
};

export default nextConfig;
