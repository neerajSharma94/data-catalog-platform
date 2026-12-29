import { Fragment } from "react";

/**
 * Renders server-side highlight fragments. The API HTML-escapes source text and only adds
 * <mark> tags, but we still never inject HTML: we split on the markers and render text nodes.
 */
export function Highlight({ html }: { html: string }) {
  const parts = html.split(/(<mark>.*?<\/mark>)/g).filter(Boolean);
  return (
    <>
      {parts.map((part, i) => {
        const m = /^<mark>(.*)<\/mark>$/.exec(part);
        return m ? <mark key={i}>{decode(m[1])}</mark> : <Fragment key={i}>{decode(part)}</Fragment>;
      })}
    </>
  );
}

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#x27;": "'",
  "&#39;": "'",
  "&#x2F;": "/",
};

export function decode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#x27|#39|#x2F);/g, (e) => ENTITIES[e] ?? e);
}
