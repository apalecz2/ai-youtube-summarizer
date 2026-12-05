import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { api } from "../api";
import type { VideoDetail } from "../types";
import { fmtDate, fmtDuration, statusPill, isRateLimited } from "../util";
import QuizView from "../components/QuizView";
import VideoTrace from "../components/VideoTrace";
import { countMatches, rehypeMarkTerms, splitMatches, termsRegex } from "../highlight";

export default function VideoPage() {
  const { id = "" } = useParams();
  const [data, setData] = useState<VideoDetail | null>(null);
  const [error, setError] = useState("");
  const [showTranscript, setShowTranscript] = useState(false);
  const [action, setAction] = useState("");
  // Search terms carried over from the Library (?hl=term&hl=term).
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const backTo = (location.state as { from?: string } | null)?.from;
  const terms = sp.getAll("hl");
  const termsKey = JSON.stringify(terms);
  const regex = useMemo(() => termsRegex(terms), [termsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [activeHit, setActiveHit] = useState(0);
  const transcriptRef = useRef<HTMLDivElement>(null);

  async function retry() {
    try {
      await api.retryVideo(id);
      setAction("Re-queued — it'll reprocess shortly.");
    } catch (e) {
      setAction(`Error: ${(e as Error).message}`);
    }
  }

  async function dismiss() {
    try {
      await api.dismissVideo(id);
      setAction("Dismissed — removed from 'needs attention'.");
    } catch (e) {
      setAction(`Error: ${(e as Error).message}`);
    }
  }

  useEffect(() => {
    setData(null);
    api.getVideo(id).then(setData).catch((e) => setError((e as Error).message));
  }, [id]);

  const summaryHits = useMemo(() => countMatches(data?.summary?.summary_md ?? "", regex), [data, regex]);
  const transcriptPieces = useMemo(
    () => (regex && data?.transcript ? splitMatches(data.transcript.text, regex) : null),
    [data, regex],
  );
  const transcriptHits = transcriptPieces?.filter((p) => p.hit).length ?? 0;

  // Matches only in the transcript? Open it so the hit is visible straight away.
  useEffect(() => {
    if (transcriptHits > 0 && summaryHits === 0) setShowTranscript(true);
    setActiveHit(0);
  }, [transcriptHits, summaryHits]);

  function jumpTo(i: number) {
    if (!transcriptHits) return;
    const n = ((i % transcriptHits) + transcriptHits) % transcriptHits;
    setActiveHit(n);
    setShowTranscript(true);
    requestAnimationFrame(() => {
      const el = transcriptRef.current?.querySelector(`[data-hit="${n}"]`) as HTMLElement | null;
      const box = transcriptRef.current;
      if (el && box) box.scrollTo({ top: el.offsetTop - box.offsetTop - box.clientHeight / 2, behavior: "smooth" });
    });
  }

  function clearHighlights() {
    setSp((prev) => { const next = new URLSearchParams(prev); next.delete("hl"); return next; }, { replace: true, state: location.state });
  }

  if (error) return <div className="empty">Error: {error}</div>;
  if (!data) return <p className="muted">Loading…</p>;

  const { video, summary, transcript } = data;

  return (
    <>
      <p>
        {backTo
          ? <Link to={backTo}>← Back to results</Link>
          : <Link to="/library">← Back to library</Link>}
      </p>

      {regex && (
        <div className="hl-banner">
          <span>
            Highlighting <strong>{terms.join(", ")}</strong>
            {" — "}{summaryHits} in summary{transcript ? `, ${transcriptHits} in transcript` : ""}
          </span>
          {transcriptHits > 0 && (
            <span className="row" style={{ gap: 6 }}>
              <button onClick={() => jumpTo(activeHit - 1)} title="Previous transcript match">↑</button>
              <span className="muted">{activeHit + 1}/{transcriptHits}</span>
              <button onClick={() => jumpTo(activeHit + 1)} title="Next transcript match">↓</button>
            </span>
          )}
          <button className="link-button" onClick={clearHighlights}>Clear</button>
        </div>
      )}

      <div className="card">
        <h2 style={{ marginTop: 0 }}>{video.title ?? video.video_id}</h2>
        <div className="row muted">
          <span>{video.channel_name ?? "Unknown channel"}</span>
          {video.duration ? <span>· {fmtDuration(video.duration)}</span> : null}
          <span className={`pill ${statusPill(video.status)}`}>{video.status}</span>
          {video.url && <a href={video.url} target="_blank" rel="noreferrer">Watch on YouTube ↗</a>}
        </div>
        {video.skip_reason && video.status !== "failed" && (
          <p className="muted">Note: {video.skip_reason}</p>
        )}
      </div>

      {video.status === "failed" && video.skip_reason && (
        <div className="card error-banner">
          <h3 style={{ marginTop: 0 }}>
            {isRateLimited(video.skip_reason) ? "⛔ Failed — YouTube rate limit" : "⚠ Processing failed"}
          </h3>
          {isRateLimited(video.skip_reason) && (
            <p className="muted" style={{ marginTop: 0 }}>
              This video likely <strong>does</strong> have a transcript — the fetch was blocked by YouTube
              rate-limiting this server's IP, not by a missing caption track. Retry once the block clears,
              or route YouTube traffic through a different IP.
            </p>
          )}
          <pre className="error-detail">{video.skip_reason}</pre>
          <div className="row" style={{ marginTop: 10 }}>
            <button onClick={retry}>Retry</button>
            <button onClick={dismiss}>Dismiss</button>
            {video.url && (
              <a href={video.url} target="_blank" rel="noreferrer">Watch on YouTube ↗</a>
            )}
          </div>
          {action && <p className="muted" style={{ marginBottom: 0 }}>{action}</p>}
        </div>
      )}

      {summary ? (
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3 style={{ margin: 0 }}>Summary</h3>
            <span className="muted">{summary.model} · {fmtDate(summary.created_at)}</span>
          </div>
          <div className="summary-md">
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkMath]}
              rehypePlugins={[[rehypeMarkTerms, { regex }], rehypeKatex]}
            >
              {summary.summary_md}
            </ReactMarkdown>
          </div>
        </div>
      ) : (
        <div className="card muted">No summary yet — it may still be queued.</div>
      )}

      {transcript && (
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3 style={{ margin: 0 }}>Transcript <span className="muted">({transcript.source})</span></h3>
            <button onClick={() => setShowTranscript((v) => !v)}>
              {showTranscript ? "Hide" : "Show"}
            </button>
          </div>
          {showTranscript && (
            <div className="transcript" style={{ marginTop: 12 }} ref={transcriptRef}>
              {transcriptPieces
                ? (() => {
                    let hit = -1;
                    return transcriptPieces.map((p, i) => {
                      if (!p.hit) return <span key={i}>{p.text}</span>;
                      hit += 1;
                      return (
                        <mark key={i} data-hit={hit} className={hit === activeHit ? "active" : undefined}>
                          {p.text}
                        </mark>
                      );
                    });
                  })()
                : transcript.text}
            </div>
          )}
        </div>
      )}

      {(summary || transcript) && <QuizView videoId={id} initial={data.quiz} />}

      <VideoTrace videoId={id} />
    </>
  );
}
