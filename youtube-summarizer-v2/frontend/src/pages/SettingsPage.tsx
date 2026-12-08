/**
 * Live settings. Changes save immediately and apply to the next LLM call (no
 * restart). Videos queued with a model picked beside the URL keep that model.
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import type { ClaudeHealth, LLMSettings, SettingsResponse } from "../types";

export default function SettingsPage() {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [health, setHealth] = useState<ClaudeHealth | null>(null);
  const [checking, setChecking] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    api.getSettings().then(setData).catch((e) => setErr((e as Error).message));
  }, []);

  async function save(patch: Partial<LLMSettings>) {
    setMsg("");
    setErr("");
    try {
      const r = await api.saveSettings(patch);
      setData(r);
      setMsg(`Saved. New summaries will use ${r.effective.label}.`);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function checkClaude() {
    setChecking(true);
    try {
      setHealth(await api.claudeHealth());
    } catch (e) {
      setHealth({ reachable: false, status: "error", error: (e as Error).message });
    } finally {
      setChecking(false);
    }
  }

  if (err && !data) return <div className="card"><p className="muted">Error: {err}</p></div>;
  if (!data) return <p className="muted">Loading…</p>;

  const s = data.settings;
  const claude = data.options.providers.find((p) => p.id === "claude")!;
  const models = data.options.claude_models.includes(s.claude_model) || !s.claude_model
    ? data.options.claude_models
    : [s.claude_model, ...data.options.claude_models];
  const days = health?.detail?.auth?.token_days_remaining;
  const tone = !health ? "" : !health.reachable || health.status === "error" ? "bad"
    : health.status === "warn" ? "warn" : "good";

  return (
    <>
      <h2>Settings</h2>

      <div className="card">
        <h3>AI model</h3>
        <p className="muted">
          Used for automatic summaries of new uploads, for quizzes, and for manual summaries left on “Default”.
          Changes apply to the next request.
        </p>

        <div className="settings-grid">
          <label htmlFor="provider">Provider</label>
          <select id="provider" value={s.llm_provider}
                  onChange={(e) => save({ llm_provider: e.target.value as LLMSettings["llm_provider"] })}>
            {data.options.providers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.available}>
                {p.label}{p.available ? "" : " — not configured"}
              </option>
            ))}
          </select>

          {s.llm_provider === "gemini" && (
            <>
              <span>Gemini models</span>
              <span className="muted">
                Fallback chain: {data.options.gemini_models.join(" → ")} (set by GEMINI_MODEL_CHAIN)
              </span>
            </>
          )}

          {s.llm_provider === "claude" && (
            <>
              <label htmlFor="claude-model">Claude model</label>
              <select id="claude-model" value={s.claude_model}
                      onChange={(e) => save({ claude_model: e.target.value })}>
                <option value="">Runner profile default</option>
                {models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>

              <label htmlFor="fallback">If Claude fails</label>
              <label className="row" style={{ gap: 6 }}>
                <input id="fallback" type="checkbox" checked={s.claude_fallback_to_gemini}
                       onChange={(e) => save({ claude_fallback_to_gemini: e.target.checked })} />
                <span>Fall back to Gemini (otherwise the video waits and retries on Claude)</span>
              </label>
            </>
          )}
        </div>

        <p className="muted" style={{ marginBottom: 0 }}>
          Currently in use: <b>{data.effective.label}</b>. While YouTube transcript fetching is suspended,
          videos are summarized by Gemini straight from their URL whatever is selected here, because Claude
          can’t watch a video.
        </p>
        {msg && <p className="muted" style={{ marginBottom: 0 }}>{msg}</p>}
        {err && <p className="muted" style={{ marginBottom: 0, color: "var(--accent)" }}>Error: {err}</p>}
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3>Claude runner</h3>
          <button onClick={checkClaude} disabled={!data.claude_runner.url || checking}>
            {checking ? "Checking…" : "Check connection"}
          </button>
        </div>
        {claude.available ? (
          <p className="muted">
            {data.claude_runner.url} · profile <code>{data.claude_runner.profile}</code>
          </p>
        ) : (
          <p className="muted">
            Not configured. Set <code>CLAUDE_RUNNER_URL</code> and <code>CLAUDE_RUNNER_KEY</code> in the
            backend environment and restart to enable Claude.
          </p>
        )}
        {health && (
          <p className="row" style={{ marginBottom: 0 }}>
            <span className={`pill ${tone}`}>{health.reachable ? health.status : "unreachable"}</span>
            {days != null && <span className="muted">subscription token expires in {days} days</span>}
            {health.error && <span className="muted">{health.error}</span>}
          </p>
        )}
      </div>
    </>
  );
}
