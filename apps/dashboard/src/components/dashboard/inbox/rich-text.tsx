// WhatsApp-style inline formatting renderer (owner request 2026-12-03):
// customers and the AI write *bold*, _italic_, ~strike~, ```mono``` (WhatsApp
// syntax) and sometimes **bold** / ~~strike~~ (model markdown) - all must
// render as formatted text instead of raw markers. Plain text passes through
// unchanged; unmatched markers stay literal. No nesting - WhatsApp doesn't
// nest either.
//
// Used by the chat bubbles and the conversation-list preview; keep the
// output inline-only so both truncating and whitespace-pre-line parents work.
import React, { type ReactNode } from "react";

const TOKEN =
  /```([\s\S]+?)```|\*\*([^*]+?)\*\*|\*([^*\n]+?)\*|~~([^~\n]+?)~~|~([^~\n]+?)~|_([^_\n]+?)_/g;

export function WhatsAppText({ text }: { text: string }) {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(TOKEN)) {
    const idx = m.index ?? 0;
    if (idx > last) nodes.push(text.slice(last, idx));
    if (m[1] !== undefined) {
      nodes.push(
        <code key={key++} className="rounded bg-black/10 px-1 font-mono text-[0.95em]">
          {m[1]}
        </code>
      );
    } else if (m[2] !== undefined || m[3] !== undefined) {
      nodes.push(<strong key={key++}>{m[2] ?? m[3]}</strong>);
    } else if (m[4] !== undefined || m[5] !== undefined) {
      nodes.push(
        <span key={key++} className="line-through">
          {m[4] ?? m[5]}
        </span>
      );
    } else if (m[6] !== undefined) {
      nodes.push(<em key={key++}>{m[6]}</em>);
    }
    last = idx + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return <>{nodes}</>;
}
