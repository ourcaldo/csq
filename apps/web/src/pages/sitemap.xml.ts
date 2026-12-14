import type { GetServerSideProps } from "next";
import { SITE_URL } from "@/lib/site-url";

// Audit 2026-11-29 L28: sitemap <loc> entries must be absolute URLs, so the
// file is rendered per request from NEXT_PUBLIC_SITE_URL instead of the
// relative static copy that lived at public/sitemap.xml.
// Owner request 2026-12-14: legal + support pages added.

const PAGES: { path: string; priority: string }[] = [
  { path: "/", priority: "1.0" },
  { path: "/getting-started", priority: "0.8" },
  { path: "/kontak", priority: "0.6" },
  { path: "/syarat-ketentuan", priority: "0.3" },
  { path: "/privasi", priority: "0.3" },
  { path: "/refund", priority: "0.3" },
];

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${PAGES.map(
  (p) => `  <url>
    <loc>${SITE_URL}${p.path}</loc>
    <changefreq>weekly</changefreq>
    <priority>${p.priority}</priority>
  </url>`
).join("\n")}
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
