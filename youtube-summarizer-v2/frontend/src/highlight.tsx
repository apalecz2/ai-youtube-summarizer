/**
 * Search-term highlighting.
 *
 * Two sources of highlighting:
 *  - Server-marked text (Library titles/snippets): the backend wraps matches in
 *    \u0002…\u0003, which can't collide with real text. `Highlighted` renders
 *    those as <mark> without ever touching innerHTML.
 *  - Client-side (VideoPage): the search terms are re-matched with a regex that
 *    approximates the backend's porter stemming ("learning" → learn\w*).
 */
import { Fragment } from "react";

const OPEN = "\u0002";
const CLOSE = "\u0003";

export function Highlighted({ text }: { text: string }) {
  const parts = text.split(new RegExp(`(${OPEN}[^${CLOSE}]*${CLOSE})`));
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith(OPEN)
          ? <mark key={i}>{p.slice(1, -1)}</mark>
          : <Fragment key={i}>{p}</Fragment>,
      )}
    </>
  );
}

/** Snippets of summary_md are raw Markdown; strip the syntax so they read as prose. */
export function cleanSnippet(s: string): string {
  return s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")      // links/images → text
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")               // headings
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")          // list bullets
    .replace(/^\s*>\s?/gm, "")                        // blockquotes
    .replace(/\*\*|__|`+|\$\$?|\|/g, "")              // emphasis, code, math, tables
    .replace(/(^|\s)[*_](\S)/g, "$1$2")               // leading single * / _
    .replace(/(\S)[*_](?=[\s.,;:!?)]|$)/g, "$1")               // trailing single * / _
    .replace(/\s+/g, " ")
    .trim();
}

const SUFFIXES = ["ations", "ation", "ingly", "ings", "ing", "edly", "ed", "ies", "es", "ers", "er", "ly", "s"];

/** Rough stem so client highlighting lines up with the backend's porter stemmer. */
function stem(word: string): string {
  const w = word.toLowerCase();
  for (const suf of SUFFIXES) {
    if (w.endsWith(suf) && w.length - suf.length >= 3) return w.slice(0, -suf.length);
  }
  return w;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A global, case-insensitive regex matching any of the search terms, or null. */
export function termsRegex(terms: string[]): RegExp | null {
  const alts = terms
    .map((t) => t.trim())
    .filter((t) => /\w/.test(t))
    .map((t) =>
      /\s/.test(t)
        ? `${t.split(/\s+/).map(escapeRe).join("\\s+")}(?!\\w)` // phrase: exact words in order
        : `${escapeRe(stem(t))}\\w*`,                  // word: stem + any ending
    );
  if (!alts.length) return null;
  // Longest first so a phrase wins over its own first word.
  alts.sort((a, b) => b.length - a.length);
  return new RegExp(`(?<![\\w])(?:${alts.join("|")})`, "gi");
}

export function countMatches(text: string, re: RegExp | null): number {
  if (!re) return 0;
  return text.match(new RegExp(re.source, re.flags))?.length ?? 0;
}

/** Split text into alternating [plain, match, plain, match, …] pieces. */
export function splitMatches(text: string, re: RegExp): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  const r = new RegExp(re.source, re.flags);
  let last = 0;
  for (let m = r.exec(text); m; m = r.exec(text)) {
    if (m[0] === "") { r.lastIndex++; continue; }
    if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

// ── rehype plugin: wrap term matches in rendered Markdown with <mark> ──
// Minimal structural hast types (avoids depending on @types/hast directly).
type HText = { type: "text"; value: string };
type HElement = {
  type: "element";
  tagName: string;
  properties?: { className?: unknown };
  children: HNode[];
};
type HNode = HText | HElement | { type: string; children?: HNode[] };

const SKIP_TAGS = new Set(["code", "pre", "script", "style", "mark"]);

function skipElement(el: HElement): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true;
  const cls = el.properties?.className;
  const list = Array.isArray(cls) ? cls.map(String) : typeof cls === "string" ? cls.split(" ") : [];
  return list.some((c) => c.includes("math") || c.includes("katex"));
}

export function rehypeMarkTerms(options: { regex: RegExp | null }) {
  return (tree: HNode) => {
    const { regex } = options;
    if (!regex) return;
    const walk = (node: HNode) => {
      if (!("children" in node) || !node.children) return;
      if (node.type === "element" && skipElement(node as HElement)) return;
      const next: HNode[] = [];
      for (const child of node.children) {
        if (child.type === "text") {
          for (const piece of splitMatches((child as HText).value, regex)) {
            next.push(piece.hit
              ? { type: "element", tagName: "mark", properties: {}, children: [{ type: "text", value: piece.text }] }
              : { type: "text", value: piece.text });
          }
        } else {
          walk(child);
          next.push(child);
        }
      }
      node.children = next;
    };
    walk(tree);
  };
}
