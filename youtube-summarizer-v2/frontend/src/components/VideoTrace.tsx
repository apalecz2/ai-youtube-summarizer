import { useEffect, useState } from "react";
import { api } from "../api";
import type { VideoTrace as Trace } from "../types";
import { fmtDate, fmtRel } from "../util";
import EventList from "./EventList";

/** Collapsible "what happened to this video" panel: its jobs + event history. */
export default function VideoTrace({ videoId }: { videoId: string }) {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState<Trace | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!open) return;
    setErr("");
    api.videoTrace(videoId).then(setT).catch((e) => setErr((e as Error).message));
  }, [open, videoId]);

  return (
    <details className="card disclosure" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><h2>Processing history</h2></summary>
      {err && <p className="error" role="alert">{err}</p>}
      {!t && !err && <p className="muted">Loading…</p>}
      {t && (
        <>
          <h3>Jobs</h3>
          {t.jobs.length === 0 ? <p className="muted">No jobs for this video.</p> : (
            <ul className="queue">
              {t.jobs.map((j) => (
                <li key={j.id}>
                  <span className="pill">{j.status}</span>
                  <div>
                    #{j.id}{" "}
                    <span className="muted">
                      · {j.attempts} attempt{j.attempts === 1 ? "" : "s"} · <span title={fmtDate(j.scheduled_at)}>scheduled {fmtRel(j.scheduled_at)}</span>
                      {j.last_error ? ` · ${j.last_error}` : ""}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <h3 style={{ margin: "18px 0 8px" }}>Events, oldest first</h3>
          <EventList events={t.events} linkVideos={false} />
        </>
      )}
    </details>
  );
}
