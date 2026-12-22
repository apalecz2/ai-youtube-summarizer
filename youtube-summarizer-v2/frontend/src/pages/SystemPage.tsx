import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import type { AppEvent, Diagnostics, JobRow } from "../types";
import EventList from "../components/EventList";
import { PageHeader, Skeleton, toast, toastError } from "../components/ui";
import { fmtBytes, fmtDate, fmtRel, fmtSpan } from "../util";

const LEVEL_ORDER = { bad: 0, warn: 1, ok: 2 } as const;
const JOB_STATUSES = ["pending", "running", "done", "failed", "cancelled"];

/** Counts by status, largest first; problem states are tinted. */
function StatGroup({ title, counts }: { title: string; counts: Record<string, number> }) {
  const rows = Object.entries(counts).sort((x, y) => y[1] - x[1]);
  return (
    <div>
      <h3>{title}</h3>
      <div className="stats">
        {rows.length === 0 && <span className="muted">None</span>}
        {rows.map(([status, n]) => (
          <div key={status}>
            <div className={`stat-n ${n && status === "failed" ? "bad" : n && (status === "fetching" || status === "running") ? "warn" : ""}`}>{n}</div>
            <div className="muted">{status}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function SystemPage() {
  const [d, setD] = useState<Diagnostics | null>(null);
  const [err, setErr] = useState("");
  const [auto, setAuto] = useState(true);

  // events
  const [events, setEvents] = useState<AppEvent[]>([]);
  const [level, setLevel] = useState("");
  const [source, setSource] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(200);

  // jobs
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [jobStatus, setJobStatus] = useState("");

  const load = useCallback(async () => {
    try {
      const [diag, ev, jb] = await Promise.all([
        api.diagnostics(),
        api.events({ limit, level, source, q }),
        api.jobs(jobStatus || undefined),
      ]);
      setD(diag); setEvents(ev.events); setJobs(jb.jobs); setErr("");
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [limit, level, source, q, jobStatus]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [auto, load]);

  async function act(fn: () => Promise<unknown>, done: string) {
    try { await fn(); toast(done); } catch (e) { toastError(e); }
    load();
  }

  if (!d) {
    return (
      <>
        <PageHeader title="System" />
        {err ? <div className="notice bad" role="alert">Couldn’t load diagnostics: {err}</div> : <Skeleton />}
      </>
    );
  }

  const health = [...d.health].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  const bad = health.filter((h) => h.level === "bad").length;
  const warn = health.filter((h) => h.level === "warn").length;
  const a = d.worker.activity;
  const sched = d.scheduler;
  const problemCount = Object.values(d.problems).reduce((n, rows) => n + rows.length, 0);

  return (
    <>
      <PageHeader title="System" sub={auto ? "Refreshes every 5 seconds." : "Auto-refresh is paused."}>
        <button onClick={() => setAuto((v) => !v)}>{auto ? "Pause refresh" : "Resume refresh"}</button>
        {!auto && <button onClick={load}>Refresh now</button>}
      </PageHeader>
      {err && <div className="notice bad" role="alert">Refresh failed, so these numbers may be out of date: {err}</div>}

      {/* ── Health ── */}
      <section className="card">
        <div className="card-head">
          <h2>
            Health{" "}
            <span className={`pill ${bad ? "bad" : warn ? "warn" : "good"}`}>
              {bad ? `${bad} problem${bad > 1 ? "s" : ""}` : warn ? `${warn} warning${warn > 1 ? "s" : ""}` : "All good"}
            </span>
          </h2>
          {problemCount > 0 && (
            <button onClick={() => act(api.fixStuck, "Stuck jobs queued again.")}
              title="Reset jobs stuck in 'running' (not the one the worker is actively on) back to pending">
              Fix stuck jobs
            </button>
          )}
        </div>
        <ul className="health">
          {health.map((h) => (
            <li key={h.id}>
              <span className={`dot ${h.level}`} />
              <div>
                <div>{h.title}</div>
                {h.detail && <div className="muted">{h.detail}</div>}
              </div>
            </li>
          ))}
        </ul>
        {problemCount > 0 && (
          <details>
            <summary className="muted">Show the affected rows</summary>
            {Object.entries(d.problems).filter(([, rows]) => rows.length).map(([k, rows]) => (
              <div key={k}>
                <strong>{k}</strong>
                <pre className="error-detail">{JSON.stringify(rows, null, 1)}</pre>
              </div>
            ))}
          </details>
        )}
      </section>

      {/* ── Right now ── */}
      <section className="card">
        <h2>Right now</h2>
        <div className="grid">
          <div>
            <h3>Worker</h3>
            {a ? (
              <div>
                Processing <Link to={`/videos/${a.video_id}`}>{a.video_id}</Link> (job #{a.job_id}, attempt {a.attempt})
                <div className="muted">
                  Stage: <strong>{a.stage}</strong> for {a.stage_seconds}s · job running {a.running_seconds}s
                </div>
              </div>
            ) : d.backoff.manual ? (
              <div>Paused by you, resumes {fmtRel(d.backoff.blocked_until, d.now)}</div>
            ) : (
              <div>Idle, waiting for the next job</div>
            )}
            <div className="muted">
              Heartbeat {d.worker.seconds_since_heartbeat != null ? `${Math.round(d.worker.seconds_since_heartbeat)}s ago` : "never"}
            </div>
          </div>
          <div>
            <h3>YouTube access</h3>
            <div>
              {d.backoff.mode === "manual" ? "Paused by you"
                : d.backoff.mode === "fallback" ? `Suspended (level ${d.backoff.backoff_level}), using direct Gemini. YouTube retry ${fmtRel(d.backoff.blocked_until, d.now)}`
                : d.backoff.mode === "suspect" ? `Checking: ${d.backoff.suspect_video_id} failed, waiting for a second video`
                : (d.backoff.backoff_level ? `OK (level ${d.backoff.backoff_level})` : "OK")}
            </div>
            <div className="muted">
              Last block: {d.backoff.last_block_at ? fmtRel(d.backoff.last_block_at, d.now) : "never"} · last success:{" "}
              {d.backoff.last_success_at ? fmtRel(d.backoff.last_success_at, d.now) : "never"}
            </div>
          </div>
          <div>
            <h3>Channel scan</h3>
            <div>Next scan {sched.next_poll_in_seconds != null ? fmtRel(d.now + sched.next_poll_in_seconds, d.now) : "not scheduled"}</div>
            <div className="muted">
              {sched.last_discovery
                ? `Last: ${fmtRel(sched.last_discovery.at, d.now)}, ${sched.last_discovery.new} new, ${sched.last_discovery.filtered} filtered, ${sched.last_discovery.pre_existing} pre-existing (${sched.last_discovery.channels} channels)`
                : "No scan since this app started"}
            </div>
          </div>
        </div>
      </section>

      {/* ── Database ── */}
      <section className="card">
        <h2>Videos and queue</h2>
        <div className="grid">
          <StatGroup title="Videos" counts={d.videos} />
          <StatGroup title="Jobs" counts={d.queue} />
          <StatGroup title="Changed in the last 24 hours" counts={d.videos_last_24h} />
        </div>
      </section>

      {/* ── Gemini usage ── */}
      <section className="card">
        <div className="card-head">
          <h2>Gemini requests today</h2>
          <span className="muted">Resets at midnight Pacific, in {fmtSpan(d.gemini[0]?.resets_in_seconds ?? 0)}</span>
        </div>
        {d.gemini.map((g, i) => {
          const pct = Math.min(100, Math.round((g.used / g.limit) * 100));
          const tone = g.exhausted ? "bad" : pct >= 80 ? "warn" : "good";
          return (
            <div key={g.model} className="usage-row">
              <div className="row between">
                <span>{i + 1}. {g.model}{i === d.gemini.length - 1 ? <span className="muted"> (last resort)</span> : null}</span>
                <span className="muted">
                  {g.used} / {g.limit} requests · {g.tokens_today.toLocaleString()} input tokens
                  {g.exhausted ? " · spent, skipped until reset"
                    : g.projected_exhaustion_in_seconds != null ? ` · on pace to run out in ~${fmtSpan(g.projected_exhaustion_in_seconds)}` : ""}
                </span>
              </div>
              <div className="bar"><div className={`bar-fill ${tone}`} style={{ width: `${pct}%` }} /></div>
              <div className="muted">
                Last minute: {g.tokens_last_minute.toLocaleString()} / {g.tpm_budget.toLocaleString()} input tokens
              </div>
            </div>
          );
        })}
        <p className="muted" style={{ marginTop: 18 }}>
          A model at its daily limit is skipped before any request is made, and the next one in the order above is used.
        </p>
      </section>

      {/* ── Jobs ── */}
      <section className="card">
        <div className="card-head">
          <h2>Jobs</h2>
          <select aria-label="Job status" value={jobStatus} onChange={(e) => setJobStatus(e.target.value)}>
            <option value="">All statuses</option>
            {JOB_STATUSES.map((s) => <option key={s}>{s}</option>)}
          </select>
        </div>
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Jobs">
          <table className="jobs">
            <thead>
              <tr><th>#</th><th>Video</th><th>Job</th><th>Video status</th><th>Tries</th><th>Scheduled</th><th>Last error</th></tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td>{j.id}</td>
                  <td className="title">
                    <Link to={`/videos/${j.video_id}`}>{j.title ?? j.video_id}</Link>
                    {j.priority > 0 && <span className="pill" style={{ marginLeft: 6 }}>Priority</span>}
                  </td>
                  <td><span className={`pill ${j.status === "running" ? "warn" : j.status === "failed" ? "bad" : j.status === "done" ? "good" : ""}`}>{j.status}</span></td>
                  <td>{j.video_status ?? <span className="muted">(missing)</span>}</td>
                  <td>{j.attempts}</td>
                  <td className="nowrap" title={fmtDate(j.scheduled_at)}>{fmtRel(j.scheduled_at, d.now)}</td>
                  <td className="muted">{j.last_error ?? ""}</td>
                </tr>
              ))}
              {jobs.length === 0 && <tr><td colSpan={7} className="muted">No jobs.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Event log ── */}
      <section className="card">
        <div className="card-head">
          <h2>Event log</h2>
          <div className="row">
            <input type="search" placeholder="Search events" aria-label="Search events" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 160 }} />
            <select aria-label="Level" value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="">All levels</option>
              <option value="warn">Warnings and errors</option>
              <option value="error">Errors only</option>
            </select>
            <select aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">All sources</option>
              {["worker", "job", "discovery", "gate", "scheduler", "startup", "api"].map((s) => <option key={s}>{s}</option>)}
            </select>
          </div>
        </div>
        <EventList events={events} />
        {events.length >= limit && (
          <button style={{ marginTop: 10 }} onClick={() => setLimit((l) => l + 200)}>Load more</button>
        )}
      </section>

      {/* ── Config ── */}
      <details className="card disclosure">
        <summary><h2>Configuration and storage</h2></summary>
        <table className="kv">
          <tbody>
            {([
              ["Scan interval", `${d.config.poll_interval_minutes} min`],
              ["Fetch spread window", `${d.config.fetch_spread_minutes} min`],
              ["Jitter between fetches", `${d.config.fetch_jitter_seconds[0]}–${d.config.fetch_jitter_seconds[1]}s`],
              ["Block suspension schedule", d.config.backoff_schedule_minutes.map((m) => fmtSpan(m * 60)).join(" → ")],
              ["Block check timeout", `${d.config.suspect_timeout_minutes}m (a lone failure is treated as a one-off after this)`],
              ["Gemini models (in order)", d.config.gemini_models.join(" → ")],
              ["Gemini input budget", `${d.config.gemini_tpm_budget.toLocaleString()} tokens/min per model`],
              ["Skip shorter than / longer than", `${d.config.min_duration_seconds}s / ${d.config.max_duration_seconds}s`],
              ["Cookies", d.config.cookies.exists ? `${d.config.cookies_file} (${fmtBytes(d.config.cookies.bytes)}, modified ${fmtRel(d.config.cookies.modified_at ?? null, d.now)})` : `none (${d.config.cookies_file} missing)`],
              ["Proxy", d.config.proxy_set ? "set" : "none"],
              ["Impersonation", d.config.impersonate ? `${d.config.impersonate} (curl_cffi ${d.config.curl_cffi_installed ? "installed" : "MISSING"})` : "off"],
              ["yt-dlp / Python", `${d.config.ytdlp_version ?? "?"} / ${d.config.python_version}`],
              ["Gemini key", d.config.gemini_key_set ? "set" : "MISSING"],
              ["Email", d.config.email_configured ? "configured" : "not configured"],
              ["Data folder", d.config.data_dir],
              ["Database", `${d.database.path} · ${fmtBytes(d.database.db.bytes)}${d.database.wal.exists ? ` + ${fmtBytes(d.database.wal.bytes)} WAL` : ""} · modified ${fmtRel(d.database.db.modified_at, d.now)}`],
              ["Table rows", Object.entries(d.tables).map(([t, n]) => `${t} ${n}`).join(", ")],
            ] as [string, string][]).map(([k, v]) => (
              <tr key={k}><td className="muted">{k}</td><td>{v}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}
