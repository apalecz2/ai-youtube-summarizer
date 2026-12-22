import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { api } from "../api";
import type { VideoDetail } from "../types";
import { DETAIL, fmtAgo, fmtDate, fmtDay, fmtDuration, statusPill, isRateLimited } from "../util";
import QuizView from "../components/QuizView";
import { Icon, Skeleton, toast, toastError, useTitle } from "../components/ui";
import VideoTrace from "../components/VideoTrace";
import { countMatches, rehypeMarkTerms, splitMatches, termsRegex } from "../highlight";

export default function VideoPage() {
  const { id = "" } = useParams();
  const [data, setData] = useState<VideoDetail | null>(null);
  const [error, setError] = useState("");
  const [showTranscript, setShowTranscript] = useState(false);
  // Search terms carried over from the Library (?hl=term&hl=term).
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const backTo = (location.state as { from?: string } | null)?.from;
  const terms = sp.getAll("hl");
  const termsKey = JSON.stringify(terms);
  const regex = useMemo(() => termsRegex(terms), [termsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [activeHit, setActiveHit] = useState(-1); // -1 until the first jump
  const transcriptRef = useRef<HTMLDivElement>(null);

  const load = useCallback(
    () => api.getVideo(id).then((d) => { setData(d); setError(""); }).catch((e) => setError((e as Error).message)),
    [id],
  );
  useEffect(() => { setData(null); setError(""); load(); }, [load]);
  useTitle(data?.video.title);

  // Still in the queue: keep checking so the summary shows up on its own.
  const waiting = data?.video.status === "queued" || data?.video.status === "fetching";
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [waiting, load]);

  async function act(call: Promise<unknown>, done: string) {
    try {
      await call;
      toast(done);
      load();
    } catch (e) {
      toastError(e);
    }
  }

  const summaryHits = useMemo(() => countMatches(data?.summary?.summary_md ?? "", regex), [data, regex]);
  const transcriptPieces = useMemo(
    () => (regex && data?.transcript ? splitMatches(data.transcript.text, regex) : null),
    [data, regex],
  );
  const transcriptHits = transcriptPieces?.filter((p) => p.hit).length ?? 0;

  // Matches only in the transcript? Open it so the hit is visible straight away.
  useEffect(() => {
    if (transcriptHits > 0 && summaryHits === 0) setShowTranscript(true);
    setActiveHit(-1);
  }, [transcriptHits, summaryHits]);

  function jumpTo(i: number) {
    if (!transcriptHits) return;
    const n = ((i % transcriptHits) + transcriptHits) % transcriptHits;
    setActiveHit(n);
    setShowTranscript(true);
    requestAnimationFrame(() => {
      // Scrolls the transcript box and the page, so the match is visible from anywhere.
      transcriptRef.current?.querySelector(`[data-hit="${n}"]`)?.scrollIntoView({ block: "center" });
    });
  }

  function clearHighlights() {
    setSp((prev) => { const next = new URLSearchParams(prev); next.delete("hl"); return next; }, { replace: true, state: location.state });
  }

  const back = (
    <Link className="back" to={backTo ?? "/library"}>
      <Icon name="back" />{backTo === "/" ? "Summaries" : backTo ? "Back to results" : "Library"}
    </Link>
  );
  if (!data) {
    return (
      <div className="narrow">
        {back}
        {error ? <div className="notice bad" role="alert">Couldn’t load this video: {error}</div> : <Skeleton rows={3} />}
      </div>
    );
  }

  const { video, summary, transcript } = data;
  const failed = video.status === "failed";
  const limited = isRateLimited(video.skip_reason);

  return (
    <div className="narrow">
      {back}

      <header className="video-title">
        <h1>{video.title ?? video.video_id}</h1>
        <div className="row between">
          <div className="muted meta">
            <span>{video.channel_name ?? "Unknown channel"}</span>
            {video.duration ? <span>{fmtDuration(video.duration)}</span> : null}
            {video.published_at ? <span>Published {fmtDay(video.published_at)}</span> : null}
            {video.status !== "summarized" && <span><span className={`pill ${statusPill(video.status)}`}>{video.status}</span></span>}
          </div>
          {video.url && (
            <a className="button" href={video.url} target="_blank" rel="noreferrer">Watch on YouTube<Icon name="external" /></a>
          )}
        </div>
        {video.skip_reason && !failed && <p className="muted" style={{ marginTop: 10 }}>Note: {video.skip_reason}</p>}
      </header>

      {regex && (
        <div className="hl-banner">
          <span>
            Highlighting <strong>{terms.join(", ")}</strong>: {summaryHits} in summary
            {transcript ? `, ${transcriptHits} in transcript` : ""}
          </span>
          <span className="row">
            {transcriptHits > 0 && (
              <span className="row" style={{ gap: 4 }}>
                <span className="muted">Transcript {activeHit >= 0 && `${activeHit + 1}/${transcriptHits}`}</span>
                <button className="ghost icon-btn" onClick={() => jumpTo(activeHit < 0 ? -1 : activeHit - 1)} aria-label="Previous transcript match"><Icon name="up" /></button>
                <button className="ghost icon-btn" onClick={() => jumpTo(activeHit + 1)} aria-label="Next transcript match"><Icon name="chevron" /></button>
              </span>
            )}
            <button className="link-button" onClick={clearHighlights}>Clear</button>
          </span>
        </div>
      )}

      {failed && (
        <section className="notice bad">
          <h2>{limited ? "YouTube blocked this fetch" : "This video couldn’t be processed"}</h2>
          {limited && (
            <p className="muted" style={{ marginTop: 6 }}>
              The video probably does have a transcript. YouTube is rate-limiting this server’s IP address, so
              retry once the block clears, or route YouTube traffic through a different IP.
            </p>
          )}
          {video.skip_reason && <pre className="error-detail">{video.skip_reason}</pre>}
          <div className="row" style={{ marginTop: 12 }}>
            <button onClick={() => act(api.retryVideo(id), "Queued again.")}>Retry</button>
            <button className="ghost" onClick={() => act(api.dismissVideo(id), "Dismissed.")}>Dismiss</button>
          </div>
        </section>
      )}

      {summary ? (
        <article className="card">
          <div className="summary-md">
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkMath]}
              rehypePlugins={[[rehypeMarkTerms, { regex }], rehypeKatex]}
            >
              {summary.summary_md}
            </ReactMarkdown>
          </div>
          <p className="muted" style={{ marginTop: 24 }}>
            {DETAIL[summary.detail_level]} summary{summary.model && ` by ${summary.model}`},{" "}
            <span title={fmtDate(summary.created_at)}>{fmtAgo(summary.created_at)}</span>
          </p>
        </article>
      ) : !failed && (
        <div className="empty" style={{ marginBottom: 12 }}>
          <strong>No summary yet</strong>
          {waiting ? "This video is in the queue. The summary will appear here when it’s ready." : "This video hasn’t been summarized."}
        </div>
      )}

      {transcript && (
        <details className="card disclosure" open={showTranscript} onToggle={(e) => setShowTranscript(e.currentTarget.open)}>
          <summary><h2>Transcript</h2>{transcript.source && <span className="muted">{transcript.source}</span>}</summary>
          <div className="transcript" ref={transcriptRef} tabIndex={0} role="region" aria-label="Transcript">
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
        </details>
      )}

      {(summary || transcript) && <QuizView key={id} videoId={id} initial={data.quiz} />}

      <VideoTrace videoId={id} />
    </div>
  );
}
