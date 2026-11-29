import type { GetServerSideProps } from "next";
import { SITE_URL } from "@/lib/site-url";

// Audit 2026-11-29 L28: sitemap <loc> entries must be absolute URLs, so the
// file is rendered per request from NEXT_PUBLIC_SITE_URL instead of the
// relative static copy that lived at public/sitemap.xml.

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_URL}/</loc>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`;

export const getServerSideProps: GetServerSideProps = async ({ res }) => {
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.write(SITEMAP);
  res.end();
  return { props: {} };
};

export default function SitemapXml() {
  return null;
}
