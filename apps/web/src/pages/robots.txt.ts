import type { GetServerSideProps } from "next";
import { SITE_URL } from "@/lib/site-url";

// Audit 2026-11-29 L28: robots.txt must reference an absolute sitemap URL,
// so it is rendered per request from NEXT_PUBLIC_SITE_URL instead of a
// static file (the static copy lived at public/robots.txt).

const ROBOTS = `User-agent: *
Allow: /
Disallow: /dashboard
Disallow: /api

Sitemap: ${SITE_URL}/sitemap.xml
`;

export const getServerSideProps: GetServerSideProps = async ({ res }) => {
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.write(ROBOTS);
  res.end();
  return { props: {} };
};

export default function RobotsTxt() {
  return null;
}
