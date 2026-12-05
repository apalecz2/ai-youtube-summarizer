/**
 * Library: browse, filter and full-text search every summarized video.
 *
 * All state lives in the URL query string (so Back, refresh and shared links
 * restore the exact view). URL params are short UI names; `toApiParams`
 * translates them into the backend's /api/library parameters.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { api } from "../api";
import type { LibraryFacets, LibraryItem, LibrarySource } from "../types";
import { Highlighted, cleanSnippet } from "../highlight";
import { fmtAgo, fmtDay, fmtDuration } from "../util";

const PAGE = 30;
const SOURCES: { key: LibrarySource; label: string }[] = [
  { key: "title", label: "Titles & channels" },
  { key: "summary", label: "Summaries" },
  { key: "transcript", label: "Transcripts" },
];
const WITHIN: Record<string, string> = {
  "24h": "Past 24 hours", "7d": "Past week", "30d": "Past month", "90d": "Past 3 months", "1y": "Past year",
};
const LENGTHS: Record<string, { label: string; min?: number; max?: number }> = {
  short: { label: "Under 10 min", max: 600 },
  medium: { label: "10–30 min", min: 600, max: 1800 },
  long: { label: "30–60 min", min: 1800, max: 3600 },
  xl: { label: "Over 1 hour", min: 3600 },
};
const DETAIL: Record<string, string> = { "1": "Overview", "2": "Thorough", "3": "Expert" };
const SORTS: Record<string, string> = {
  relevance: "Best match", newest: "Newest summaries", oldest: "Oldest summaries",
  published: "Recently published", longest: "Longest", shortest: "Shortest", title: "Title A–Z",
};

/** URL (UI) params → API params. */
function toApiParams(sp: URLSearchParams, offset: number, limit: number): URLSearchParams {
  const p = new URLSearchParams();
  const q = sp.get("q")?.trim();
  if (q) p.set("q", q);
  const scope = sp.get("in");
  if (q && scope) scope.split(",").forEach((s) => p.append("scope", s));
  const channel = sp.get("channel");
  if (channel) p.set("channel", channel);
  const within = sp.get("within");
  if (within && WITHIN[within]) {
    p.set("within", within);
    if (sp.get("date") === "published") p.set("date_field", "published");
  }
  const len = LENGTHS[sp.get("len") ?? ""];
  if (len?.min !== undefined) p.set("min_duration", String(len.min));
  if (len?.max !== undefined) p.set("max_duration", String(len.max));
  const detail = sp.get("detail");
  if (detail && DETAIL[detail]) p.set("detail", detail);
  const quiz = sp.get("quiz");
  if (quiz === "yes" || quiz === "no") p.set("has_quiz", String(quiz === "yes"));
  const sort = sp.get("sort");
  if (sort && SORTS[sort] && !(sort === "relevance" && !q)) p.set("sort", sort);
  p.set("limit", String(limit));
  p.set("offset", String(offset));
  return p;
}

export default function LibraryPage() {
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const urlQ = sp.get("q") ?? "";

  const [text, setText] = useState(urlQ);
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [terms, setTerms] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [facets, setFacets] = useState<LibraryFacets | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);               // drops responses from superseded requests
  const pushedQ = useRef(urlQ);        // last q we wrote to the URL ourselves
  const loaded = useRef(0);            // how many rows are on screen (for silent refresh)
  loaded.current = items.length;

  // Every URL param except paging decides the result set.
  const key = sp.toString();

  const update = useCallback((changes: Record<string, string | null>) => {
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === "") next.delete(k); else next.set(k, v);
      }
      return next;
    }, { replace: true });
  }, [setSp]);

  // Debounced search-as-you-type → URL.
  useEffect(() => {
    if (text === pushedQ.current) return;
    const t = setTimeout(() => {
      pushedQ.current = text;
      update({ q: text.trim() ? text : null });
    }, 250);
    return () => clearTimeout(t);
  }, [text, update]);

  // URL changed from outside (Back/Forward, a link): pull q into the input.
  useEffect(() => {
    if (urlQ !== pushedQ.current) {
      pushedQ.current = urlQ;
      setText(urlQ);
    }
  }, [urlQ]);

  const fetchPage = useCallback(async (opts: { append?: boolean; silent?: boolean } = {}) => {
    const id = ++seq.current;
    const offset = opts.append ? loaded.current : 0;
    // A silent refresh re-fetches everything already shown so nothing jumps.
    const limit = opts.silent ? Math.min(Math.max(loaded.current, PAGE), 200) : PAGE;
    if (opts.append) setLoadingMore(true);
    else if (!opts.silent) setLoading(true);
    try {
      const r = await api.library(toApiParams(new URLSearchParams(key), offset, limit));
      if (id !== seq.current) return;
      setItems((prev) => (opts.append ? [...prev, ...r.results] : r.results));
      setTotal(r.total);
      setTerms(r.terms);
      setError("");
    } catch (e) {
      if (id === seq.current && !opts.silent) setError((e as Error).message);
    } finally {
      if (id === seq.current) { setLoading(false); setLoadingMore(false); }
    }
  }, [key]);

  useEffect(() => { fetchPage(); }, [fetchPage]);

  const loadFacets = useCallback(() => { api.libraryFacets().then(setFacets).catch(() => {}); }, []);
  useEffect(loadFacets, [loadFacets]);

  // Keep the list fresh as the worker finishes videos (only while visible).
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      loadFacets();
      fetchPage({ silent: true });
    }, 30000);
    return () => clearInterval(t);
  }, [fetchPage, loadFacets]);

  // "/" focuses the search box from anywhere on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const searching = !!urlQ.trim();
  const scope = useMemo(
    () => new Set((sp.get("in") ?? SOURCES.map((s) => s.key).join(",")).split(",")),
    [sp],
  );
  const sort = sp.get("sort") && SORTS[sp.get("sort")!] && !(sp.get("sort") === "relevance" && !searching)
    ? sp.get("sort")!
    : searching ? "relevance" : "newest";

  function toggleScope(k: LibrarySource) {
    const next = new Set(scope);
    if (next.has(k)) next.delete(k); else next.add(k);
    if (next.size === 0) return; // must search somewhere
    update({ in: next.size === SOURCES.length ? null : SOURCES.filter((s) => next.has(s.key)).map((s) => s.key).join(",") });
  }

  // Active-filter chips, each removable on its own.
  const chips: { label: string; clear: Record<string, null> }[] = [];
  if (sp.get("channel")) chips.push({ label: sp.get("channel")!, clear: { channel: null } });
  if (WITHIN[sp.get("within") ?? ""]) {
    chips.push({
      label: `${sp.get("date") === "published" ? "Published" : "Summarized"} ${WITHIN[sp.get("within")!].toLowerCase()}`,
      clear: { within: null, date: null },
    });
  }
  if (LENGTHS[sp.get("len") ?? ""]) chips.push({ label: LENGTHS[sp.get("len")!].label, clear: { len: null } });
  if (DETAIL[sp.get("detail") ?? ""]) chips.push({ label: `${DETAIL[sp.get("detail")!]} detail`, clear: { detail: null } });
  if (sp.get("quiz") === "yes") chips.push({ label: "Has quiz", clear: { quiz: null } });
  if (sp.get("quiz") === "no") chips.push({ label: "No quiz yet", clear: { quiz: null } });
  if (searching && sp.get("in")) {
    chips.push({
      label: `In: ${SOURCES.filter((s) => scope.has(s.key)).map((s) => s.label.toLowerCase()).join(", ")}`,
      clear: { in: null },
    });
  }

  function clearAll() {
    pushedQ.current = "";
    setText("");
    setSp(new URLSearchParams(), { replace: true });
  }

  const from = location.pathname + location.search;
  const hl = terms.map((t) => `hl=${encodeURIComponent(t)}`).join("&");

  return (
    <>
      <div className="library-search">
        <span className="library-search-icon" aria-hidden>⌕</span>
        <input
          ref={inputRef}
          type="search"
          placeholder="Search titles, channels, summaries and transcripts…   ( / )"
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") setText(""); }}
          aria-label="Search the library"
        />
      </div>

      <details className="search-tips">
        <summary>Search tips</summary>
        <ul>
          <li><code>neural network</code> — both words, anywhere (matches “networks”, “learned”… too)</li>
          <li><code>"gradient descent"</code> — exact phrase</li>
          <li><code>python OR rust</code> — either word</li>
          <li><code>-crypto</code> — exclude videos that mention it</li>
          <li><code>neuro*</code> — words starting with “neuro”</li>
          <li>Press <kbd>/</kbd> to jump to the search box, <kbd>Esc</kbd> to clear it.</li>
        </ul>
      </details>

      <div className="filters">
        <select
          value={sp.get("channel") ?? ""}
          onChange={(e) => update({ channel: e.target.value || null })}
          aria-label="Channel"
        >
          <option value="">All channels{facets ? ` (${facets.channels.length})` : ""}</option>
          {facets?.channels.map((c) => (
            <option key={c.name} value={c.name}>{c.name} ({c.count})</option>
          ))}
          {/* Keep a selected channel visible even if facets haven't loaded / it has no summaries. */}
          {sp.get("channel") && facets && !facets.channels.some((c) => c.name === sp.get("channel")) && (
            <option value={sp.get("channel")!}>{sp.get("channel")}</option>
          )}
        </select>

        <select
          value={WITHIN[sp.get("within") ?? ""] ? sp.get("within")! : ""}
          onChange={(e) => update({ within: e.target.value || null, ...(e.target.value ? {} : { date: null }) })}
          aria-label="Date range"
        >
          <option value="">Any time</option>
          {Object.entries(WITHIN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {sp.get("within") && (
          <select
            value={sp.get("date") === "published" ? "published" : "summarized"}
            onChange={(e) => update({ date: e.target.value === "published" ? "published" : null })}
            aria-label="Date applies to"
          >
            <option value="summarized">by summary date</option>
            <option value="published">by publish date</option>
          </select>
        )}

        <select value={LENGTHS[sp.get("len") ?? ""] ? sp.get("len")! : ""} onChange={(e) => update({ len: e.target.value || null })} aria-label="Length">
          <option value="">Any length</option>
          {Object.entries(LENGTHS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>

        <select value={DETAIL[sp.get("detail") ?? ""] ? sp.get("detail")! : ""} onChange={(e) => update({ detail: e.target.value || null })} aria-label="Detail level">
          <option value="">Any detail</option>
          {Object.entries(DETAIL).map(([k, v]) => (
            <option key={k} value={k}>{v}{facets?.detail_levels[k] ? ` (${facets.detail_levels[k]})` : ""}</option>
          ))}
        </select>

        <select value={sp.get("quiz") ?? ""} onChange={(e) => update({ quiz: e.target.value || null })} aria-label="Quiz">
          <option value="">Quiz: any</option>
          <option value="yes">Has quiz</option>
          <option value="no">No quiz yet</option>
        </select>

        <span className="spacer" />

        <label className="sort-label">
          <span className="muted">Sort</span>
          <select value={sort} onChange={(e) => update({ sort: e.target.value })} aria-label="Sort">
            {Object.entries(SORTS)
              .filter(([k]) => k !== "relevance" || searching)
              .map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </div>

      {searching && (
        <div className="scope-row">
          <span className="muted">Search in:</span>
          {SOURCES.map((s) => (
            <button
              key={s.key}
              type="button"
              className={`chip toggle${scope.has(s.key) ? " on" : ""}`}
              aria-pressed={scope.has(s.key)}
              onClick={() => toggleScope(s.key)}
            >
              {scope.has(s.key) ? "✓ " : ""}{s.label}
            </button>
          ))}
        </div>
      )}

      <div className="results-meta">
        <span className="muted">
          {loading ? "Searching…" : error ? "" : searching
            ? `${total} result${total === 1 ? "" : "s"}${facets ? ` of ${facets.total}` : ""}`
            : `${total} summar${total === 1 ? "y" : "ies"}${chips.length && facets ? ` of ${facets.total}` : ""}`}
        </span>
        {chips.map((c) => (
          <button key={c.label} type="button" className="chip" onClick={() => update(c.clear)} title="Remove filter">
            {c.label} <span aria-hidden>×</span>
          </button>
        ))}
        {(chips.length > 0 || searching) && (
          <button type="button" className="link-button" onClick={clearAll}>Clear all</button>
        )}
      </div>

      {error && <div className="card error-banner">Search failed: {error}</div>}

      {!loading && !error && items.length === 0 && (
        <div className="empty">
          {facets?.total === 0
            ? "No summaries yet. Add channels or summarize a URL from the Summaries page."
            : <>No matches.{(chips.length > 0 || searching) && <> <button type="button" className="link-button" onClick={clearAll}>Clear search & filters</button></>}</>}
        </div>
      )}

      <div className={loading && items.length ? "results stale" : "results"}>
        {items.map((r) => (
          <Link
            key={r.video_id}
            to={`/videos/${r.video_id}${hl ? `?${hl}` : ""}`}
            state={{ from }}
            className="card result"
          >
            <div className="result-head">
              <h3>{r.title_hl ? <Highlighted text={r.title_hl} /> : (r.title ?? r.video_id)}</h3>
              {r.sources.length > 0 && (
                <span className="result-sources">
                  {r.sources.map((s) => <span key={s} className="pill">{s}</span>)}
                </span>
              )}
            </div>
            <div className="muted result-meta">
              <span>{r.channel_name ?? "Unknown channel"}</span>
              {r.duration ? <span>{fmtDuration(r.duration)}</span> : null}
              {r.published_at ? <span title="Published">Published {fmtDay(r.published_at)}</span> : null}
              <span title={`Summarized ${fmtDay(r.created_at)}`}>Summarized {fmtAgo(r.created_at)}</span>
              <span>{DETAIL[String(r.detail_level)] ?? `Level ${r.detail_level}`}</span>
              {r.has_quiz && <span>Quiz ✓</span>}
            </div>
            {r.snippet && (
              <p className="snippet">
                {r.snippet_source === "transcript" && <span className="snippet-src">Transcript</span>}
                <Highlighted text={cleanSnippet(r.snippet)} />
              </p>
            )}
          </Link>
        ))}
      </div>

      {items.length < total && !loading && (
        <div className="load-more">
          <button onClick={() => fetchPage({ append: true })} disabled={loadingMore}>
            {loadingMore ? "Loading…" : `Load more (${total - items.length} remaining)`}
          </button>
        </div>
      )}
    </>
  );
}
