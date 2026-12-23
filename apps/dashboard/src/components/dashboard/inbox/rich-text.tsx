// WhatsApp-style inline formatting renderer (owner request 2026-12-03):
// customers and the AI write *bold*, _italic_, ~strike~, ```mono``` (WhatsApp
// syntax) and sometimes **bold** / ~~strike~~ (model markdown) - all must
// render as formatted text instead of raw markers. Plain text passes through
// unchanged; unmatched markers stay literal. No nesting - WhatsApp doesn't
// nest either.
//
// Used by the chat bubbles and the conversation-list preview; keep the
// output inline-only so both truncating and whitespace-pre-line parents work.
import React, { useEffect, useRef, useState, type ReactNode } from "react";

const TOKEN =
  /```([\s\S]+?)```|\*\*([^*]+?)\*\*|\*([^*\n]+?)\*|~~([^~\n]+?)~~|~([^~\n]+?)~|_([^_\n]+?)_/g;
const URL_TOKEN = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi;

const MEDIA_PLACEHOLDERS: Record<string, string> = {
  image: "Mengirim gambar",
  media: "Mengirim media",
  document: "Mengirim dokumen",
  video: "Mengirim video",
  audio: "Mengirim audio",
  sticker: "Mengirim stiker",
  location: "Mengirim lokasi",
  contact: "Mengirim kontak",
};

// Placeholder bodies like "[image]" / "[media]" come from providers when a
// media download failed or the type is not downloaded. Render them as a
// human-readable attachment label instead of raw bracket text.
export function mediaPlaceholderLabel(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (/^\[Template:/i.test(trimmed)) return null;
  const match = trimmed.match(/^\[([a-z_]+)\]$/i);
  if (!match) return null;
  return MEDIA_PLACEHOLDERS[match[1].toLowerCase()] ?? "Mengirim media";
}

export function templateNameFromBody(body: string): string | null {
  const match = body.trim().match(/^\[Template:\s*(.+?)\]$/i);
  return match ? match[1].trim() : null;
}

// Preview text for the conversation list: never leak raw template/media
// placeholders to the left pane.
export function messagePreviewText(body: string, kind?: string): string {
  if (templateNameFromBody(body)) return "Mengirim template";
  const placeholder = mediaPlaceholderLabel(body);
  if (placeholder) return placeholder;
  const trimmed = body.trim();
  if (trimmed) return trimmed;
  if (kind === "MEDIA") return "Mengirim media";
  if (kind === "OTHER") return "Pesan";
  return "";
}

type LinkPreviewData = {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
};

type LinkPreviewResponse = {
  success?: boolean;
  data?: LinkPreviewData;
};

type PreviewPosition = {
  left: number;
  top: number;
  width: number;
  above: boolean;
};

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function trimUrl(raw: string): { url: string; suffix: string } {
  let url = raw;
  let suffix = "";
  while (/[.,;:!?]$/.test(url)) {
    suffix = url.slice(-1) + suffix;
    url = url.slice(0, -1);
  }
  while (
    url.endsWith(")") &&
    (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)
  ) {
    suffix = ")" + suffix;
    url = url.slice(0, -1);
  }
  return { url, suffix };
}

function LinkPreview({ href, label }: { href: string; label: string }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<LinkPreviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [position, setPosition] = useState<PreviewPosition | null>(null);
  const anchorRef = useRef<HTMLAnchorElement | null>(null);
  const requestedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  async function loadPreview(): Promise<void> {
    if (requestedRef.current) return;
    requestedRef.current = true;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/dashboard/link-preview?url=${encodeURIComponent(href)}`
      );
      if (!res.ok) return;
      const json: LinkPreviewResponse = await res.json();
      if (json.success && json.data) {
        setPreview(json.data);
        setImageFailed(false);
      }
    } catch {
      // Fallback card below still shows the hostname and link text.
    } finally {
      setLoading(false);
    }
  }

  function showPreview(): void {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(288, Math.max(200, window.innerWidth - 16));
      const left = Math.min(
        Math.max(8, rect.left),
        Math.max(8, window.innerWidth - width - 8)
      );
      const above = rect.bottom + 220 > window.innerHeight;
      const top = above ? Math.max(8, rect.top - 8) : rect.bottom + 8;
      setPosition({ left, top, width, above });
      setOpen(true);
      void loadPreview();
    }, 160);
  }

  function hidePreview(): void {
    if (timerRef.current) clearTimeout(timerRef.current);
    setOpen(false);
  }

  const host = preview?.siteName || hostnameOf(href);
  const title = preview?.title || label;
  return (
    <span
      className="relative inline-block max-w-full align-baseline"
      onMouseEnter={showPreview}
      onMouseLeave={hidePreview}
    >
      <a
        ref={anchorRef}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={href}
        onFocus={showPreview}
        onBlur={hidePreview}
        className="break-words underline decoration-current/40 underline-offset-2 hover:decoration-current"
      >
        {label}
      </a>
      {open && position && (
        <span
          role="tooltip"
          style={{
            left: position.left,
            top: position.top,
            width: position.width,
            transform: position.above ? "translateY(-100%)" : undefined,
          }}
          className="pointer-events-none fixed z-50 block overflow-hidden rounded-xl border border-slate-200 bg-white text-left text-slate-900 shadow-xl"
        >
          {loading && !preview ? (
            <span className="block p-3 text-xs text-slate-500">
              Memuat pratinjau...
            </span>
          ) : preview ? (
            <>
              {preview.image && !imageFailed && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={preview.image}
                  alt=""
                  loading="lazy"
                  onError={() => setImageFailed(true)}
                  className="block h-32 w-full object-cover"
                />
              )}
              <span className="block p-3">
                <span className="block truncate text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  {host}
                </span>
                <span className="mt-1 line-clamp-2 text-xs font-semibold leading-snug text-slate-900">
                  {title}
                </span>
                {preview.description && (
                  <span className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-500">
                    {preview.description}
                  </span>
                )}
              </span>
            </>
          ) : (
            <span className="block p-3">
              <span className="block truncate text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                {host}
              </span>
              <span className="mt-1 block break-words text-xs font-medium text-slate-700">
                {label}
              </span>
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function renderLinkedText(
  text: string,
  interactiveLinks: boolean,
  keyBase: string
): ReactNode[] {
  if (!interactiveLinks) return [text];
  const nodes: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(URL_TOKEN)) {
    const at = match.index ?? 0;
    if (at > last) nodes.push(text.slice(last, at));
    const raw = match[0];
    const { url, suffix } = trimUrl(raw);
    if (url) {
      const href = url.toLowerCase().startsWith("www.") ? `https://${url}` : url;
      nodes.push(
        <LinkPreview key={`${keyBase}-${index++}`} href={href} label={url} />
      );
    }
    if (suffix) nodes.push(suffix);
    last = at + raw.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function WhatsAppText({
  text,
  interactiveLinks = false,
}: {
  text: string;
  interactiveLinks?: boolean;
}) {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(TOKEN)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      nodes.push(
        ...renderLinkedText(
          text.slice(last, idx),
          interactiveLinks,
          `plain-${key++}`
        )
      );
    }
    if (m[1] !== undefined) {
      nodes.push(
        <code key={key++} className="rounded bg-black/10 px-1 font-mono text-[0.95em]">
          {renderLinkedText(m[1], interactiveLinks, `code-${key++}`)}
        </code>
      );
    } else if (m[2] !== undefined || m[3] !== undefined) {
      nodes.push(
        <strong key={key++}>
          {renderLinkedText(m[2] ?? m[3], interactiveLinks, `bold-${key++}`)}
        </strong>
      );
    } else if (m[4] !== undefined || m[5] !== undefined) {
      nodes.push(
        <span key={key++} className="line-through">
          {renderLinkedText(m[4] ?? m[5], interactiveLinks, `strike-${key++}`)}
        </span>
      );
    } else if (m[6] !== undefined) {
      nodes.push(
        <em key={key++}>
          {renderLinkedText(m[6], interactiveLinks, `em-${key++}`)}
        </em>
      );
    }
    last = idx + m[0].length;
  }
  if (last < text.length) {
    nodes.push(
      ...renderLinkedText(text.slice(last), interactiveLinks, `tail-${key++}`)
    );
  }
  return <>{nodes}</>;
}
