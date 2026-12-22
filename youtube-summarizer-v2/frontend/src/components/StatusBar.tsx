import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import type { SystemStatus } from "../types";
import { fmtSpan } from "../util";
import { Icon, toast, toastError } from "./ui";

// Mirrors backend gate.MAX_MANUAL_COOLDOWN_MINUTES (30 days).
const MAX_COOLDOWN_MINUTES = 30 * 24 * 60;

/** "now" / "45s" / "3m" / "2h 5m" from a seconds-until value. */
const fmtIn = (seconds: number) => (seconds <= 0 ? "now" : seconds < 60 ? `${seconds}s` : fmtSpan(seconds));

/** The one thing worth knowing about fetching right now, worst first. */
function describe({ worker, backoff: b }: SystemStatus): { tone: string; label: string; detail: string } {
  if (worker.stalled) return {
    tone: "bad", label: worker.alive ? "Worker stalled" : "Worker not running",
    detail: "The background worker isn’t picking up jobs. Queued videos will wait until the app is restarted.",
  };
  if (b.manual) return {
    tone: "warn", label: "Fetching paused",
    detail: `You paused transcript fetching. It resumes in ${fmtIn(b.seconds_remaining)}. Channels are still scanned.`,
  };
  if (b.mode === "fallback") return {
    tone: "warn", label: "Using direct Gemini",
    detail: `YouTube blocked two videos in a row, so Gemini is summarizing straight from video URLs. YouTube is retried in ${fmtSpan(b.seconds_remaining)} (level ${b.backoff_level}).`,
  };
  if (b.mode === "suspect") return {
    tone: "warn", label: "Checking for a block",
    detail: "One video failed to fetch. The next video decides whether it was a one-off or a real YouTube block.",
  };
  if (b.recently_blocked) return {
    tone: "warn", label: "Recently rate-limited",
    detail: "YouTube’s IP flags last 12–24 hours, so some transcript fetches may still fail.",
  };
  return { tone: "good", label: "YouTube OK", detail: "Transcripts are being fetched normally." };
}

/** Header status button. Opens a panel with the next channel scan, the pause
 *  control and the processing queue. Refreshes every 15s. */
export default function StatusBar() {
  const [s, setS] = useState<SystemStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [cooldownMinutes, setCooldownMinutes] = useState("60");
  const [cooldownBusy, setCooldownBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  const load = useCallback(() => api.status().then(setS).catch(() => {}), []);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); toggle.current?.focus(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  async function scanNow() {
    setScanning(true);
    try {
      const r = await api.poll();
      toast(r.new ? `Scan finished: ${r.new} new video${r.new === 1 ? "" : "s"} queued.` : "Scan finished: nothing new.");
      await load();
    } catch (e) {
      toastError(e);
    } finally {
      setScanning(false);
    }
  }

  async function setCooldown(e: React.FormEvent) {
    e.preventDefault();
    setCooldownBusy(true);
    try {
      if (s?.backoff.manual) await api.cancelCooldown();
      else await api.startCooldown(Number(cooldownMinutes));
      await load();
    } catch (err) {
      toastError(err);
    } finally {
      setCooldownBusy(false);
    }
  }

  async function removeJob(videoId: string) {
    // Optimistically drop it so the UI feels instant; the reload reconciles.
    setS((prev) => prev && { ...prev, upcoming: prev.upcoming.filter((u) => u.video_id !== videoId) });
    try {
      await api.cancelQueued(videoId);
    } catch (e) {
      toastError(e);
    } finally {
      load();
    }
  }

  if (!s) return null;

  const { tone, label, detail } = describe(s);
  const running = s.queue.running ?? 0;
  const pending = s.queue.pending ?? 0;
  const counts = [running && `${running} running`, pending && `${pending} queued`].filter(Boolean).join(", ");

  return (
    <div className="status" ref={root}>
      <button ref={toggle} className={`ghost status-toggle ${tone}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className={`dot ${tone}`} />
        <span>{label}{counts && ` · ${counts}`}</span>
        <Icon name="chevron" />
      </button>

      {open && (
        <div className="status-panel">
          <section>
            <strong>{label}</strong>
            <p className="muted">{detail}</p>
          </section>

          <section className="row between">
            <div>
              <div>Next channel scan: {s.next_poll_in_seconds == null ? "not scheduled" : fmtIn(s.next_poll_in_seconds)}</div>
              <div className="muted">Runs every {s.poll_interval_minutes} minutes</div>
            </div>
            <button onClick={scanNow} disabled={scanning}>{scanning ? "Scanning…" : "Scan now"}</button>
          </section>

          <section>
            <form className="row between" onSubmit={setCooldown}>
              {s.backoff.manual ? <span>Transcript fetching is paused</span> : (
                <label className="row">
                  Pause fetching for
                  <input
                    type="number" required min={1} max={MAX_COOLDOWN_MINUTES}
                    value={cooldownMinutes} onChange={(e) => setCooldownMinutes(e.target.value)}
                  />
                  min
                </label>
              )}
              <button disabled={cooldownBusy}>{s.backoff.manual ? "Resume" : "Pause"}</button>
            </form>
          </section>

          <section>
            <strong>Up next</strong>
            {s.upcoming.length === 0 ? <p className="muted">The queue is empty.</p> : (
              <ul className="queue">
                {s.upcoming.map((j) => (
                  <li key={j.video_id}>
                    <div>
                      {j.url ? <a href={j.url} target="_blank" rel="noreferrer">{j.title ?? j.video_id}</a> : j.title ?? j.video_id}
                      <div className="muted">
                        {j.channel_name && `${j.channel_name} · `}
                        {j.due_in_seconds <= 0 ? "Processing soon" : `In ${fmtIn(j.due_in_seconds)}`}
                        {j.priority > 0 && " · Priority"}
                      </div>
                    </div>
                    <button className="ghost icon-btn" aria-label={`Remove ${j.title ?? j.video_id} from the queue`} title="Remove from queue"
                            onClick={() => removeJob(j.video_id)}>
                      <Icon name="close" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section><Link to="/system" onClick={() => setOpen(false)}>Open System page</Link></section>
        </div>
      )}
    </div>
  );
}
