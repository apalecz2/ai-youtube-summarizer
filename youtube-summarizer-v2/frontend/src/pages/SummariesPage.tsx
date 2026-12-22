import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import LLMSelect from "../components/LLMSelect";
import { ConfirmButton, Icon, PageHeader, Skeleton, toast, toastError } from "../components/ui";
import VideoRow from "../components/VideoRow";
import type { SettingsResponse, SummaryListItem, Video } from "../types";
import { DETAIL, fmtAgo, fmtDate, isRateLimited } from "../util";

const RECENT = 10;

export default function SummariesPage() {
  const [items, setItems] = useState<SummaryListItem[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [failures, setFailures] = useState<Video[]>([]);
  const [url, setUrl] = useState("");
  const [detail, setDetail] = useState("2");
  const [llm, setLlm] = useState("");   // "" = Settings default
  const [llmSettings, setLlmSettings] = useState<SettingsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [quickQ, setQuickQ] = useState("");
  const navigate = useNavigate();

  // Silent refresh — keeps Recent summaries / failures live as the backend
  // processes the queue, without flashing the loading state each time.
  const refresh = () => {
    api.listSummaries(RECENT)
      .then((r) => { setItems(r.summaries); setLoadError(""); })
      .catch((e) => setLoadError((e as Error).message));
    api.listVideos("failed").then((r) => setFailures(r.videos)).catch(() => {});
  };
  useEffect(() => {
    api.getSettings().then(setLlmSettings).catch(() => {});
    refresh();
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, []);

  async function summarize(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api.summarize(url.trim(), Number(detail), llm);
      toast("Queued. The summary will appear here when it’s ready.");
      setUrl("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** Run a retry/dismiss call, then drop the affected rows (all of them without an id). */
  async function resolve(call: Promise<unknown>, done: string, id?: string) {
    try {
      await call;
      setFailures((f) => (id ? f.filter((v) => v.video_id !== id) : []));
      toast(done);
    } catch (err) {
      toastError(err);
    }
  }

  return (
    <>
      <PageHeader title="Summaries" />

      <section className="card">
        <form onSubmit={summarize}>
          <label className="field">
            <span className="label">Summarize a video</span>
            <span className="row">
              <input
                className="grow"
                inputMode="url"
                placeholder="Paste a YouTube link"
                value={url}
                aria-invalid={!!error}
                aria-describedby="summarize-error"
                onChange={(e) => setUrl(e.target.value)}
              />
              <button className="primary" disabled={!url.trim() || busy}>{busy ? "Adding…" : "Summarize"}</button>
            </span>
          </label>
          {error && <p id="summarize-error" className="error" role="alert" style={{ marginTop: 8 }}>{error}</p>}
          <div className="summarize-options">
            <div className="row">
              <span className="label" id="depth-label">Detail</span>
              <div className="seg" role="radiogroup" aria-labelledby="depth-label">
                {Object.entries(DETAIL).map(([k, name]) => (
                  <label key={k}>
                    <input type="radio" name="detail" value={k} checked={detail === k} onChange={() => setDetail(k)} />
                    <span>{name}</span>
                  </label>
                ))}
              </div>
            </div>
            <label className="row">
              <span className="label">Model</span>
              <LLMSelect value={llm} onChange={setLlm} settings={llmSettings} />
            </label>
          </div>
        </form>
      </section>

      {failures.length > 0 && (
        <>
          <div className="section-head">
            <h2>Needs attention <span className="pill bad">{failures.length}</span></h2>
            <div className="row">
              <button onClick={() => resolve(api.retryFailures(), "Failed videos queued again.")}>Retry all</button>
              <ConfirmButton confirm={`Dismiss all ${failures.length}?`} onConfirm={() => resolve(api.dismissFailures(), "All failures dismissed.")}>
                Dismiss all
              </ConfirmButton>
            </div>
          </div>
          <section className="card">
            {failures.map((v) => (
              <div key={v.video_id} className="failure">
                <div>
                  <Link to={`/videos/${v.video_id}`}>{v.title ?? v.video_id}</Link>
                  <span className="pill bad">{isRateLimited(v.skip_reason) ? "Rate-limited" : "Failed"}</span>
                  <div className="muted meta">
                    <span>{v.channel_name ?? "Unknown channel"}</span>
                    {v.updated_at && <span title={fmtDate(v.updated_at)}>{fmtAgo(v.updated_at)}</span>}
                  </div>
                  {v.skip_reason && <p className="reason">{v.skip_reason.replace(/\[rate-limited\]\s*/i, "")}</p>}
                </div>
                <div className="row">
                  <button onClick={() => resolve(api.retryVideo(v.video_id), "Queued again.", v.video_id)}>Retry</button>
                  <button className="ghost" onClick={() => resolve(api.dismissVideo(v.video_id), "Dismissed.", v.video_id)}>Dismiss</button>
                </div>
              </div>
            ))}
          </section>
        </>
      )}

      <div className="section-head">
        <h2>Recent</h2>
        <Link to="/library">Browse the library</Link>
      </div>
      <form
        className="search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          navigate(quickQ.trim() ? `/library?q=${encodeURIComponent(quickQ.trim())}` : "/library");
        }}
      >
        <Icon name="search" />
        <input
          type="search"
          placeholder="Search all summaries and transcripts"
          aria-label="Search all summaries and transcripts"
          value={quickQ}
          onChange={(e) => setQuickQ(e.target.value)}
        />
      </form>

      {loadError && <div className="notice bad" role="alert">Couldn’t load summaries: {loadError}</div>}
      {!items && !loadError && <Skeleton />}
      {items?.length === 0 && (
        <div className="empty">
          <strong>No summaries yet</strong>
          Paste a link above, or <Link to="/channels">add a channel</Link> to summarize its new uploads.
        </div>
      )}
      {items?.map((s) => (
        <VideoRow key={s.id} item={s} to={`/videos/${s.video_id}`} state={{ from: "/" }}
                  meta={<span>{DETAIL[s.detail_level]}</span>} />
      ))}
      {items && items.length >= RECENT && (
        <p className="load-more"><Link to="/library">See all summaries</Link></p>
      )}
    </>
  );
}
