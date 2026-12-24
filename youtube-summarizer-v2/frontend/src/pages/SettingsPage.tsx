/**
 * Live settings. Changes save immediately and apply to the next summary (no
 * restart). Videos queued with a model picked beside the URL keep that model.
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import { PageHeader, Skeleton, toast, toastError } from "../components/ui";
import type { ClaudeHealth, LLMSettings, SettingsResponse } from "../types";

export default function SettingsPage() {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [health, setHealth] = useState<ClaudeHealth | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    api.getSettings().then(setData).catch((e) => setErr((e as Error).message));
  }, []);

  async function save(patch: Partial<LLMSettings>): Promise<boolean> {
    try {
      const r = await api.saveSettings(patch);
      setData(r);
      toast(patch.min_duration_seconds === undefined
        ? `Saved. New summaries will use ${r.effective.label}.`
        : "Saved. Applies to the next video processed.");
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  }

  async function saveMinDuration(input: HTMLInputElement, saved: number) {
    const value = input.valueAsNumber;
    if (value === saved) return;
    if (!Number.isInteger(value) || !(await save({ min_duration_seconds: value }))) input.value = String(saved);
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

  if (!data) {
    return (
      <>
        <PageHeader title="Settings" />
        {err ? <div className="notice bad" role="alert">Couldn’t load settings: {err}</div> : <Skeleton rows={2} />}
      </>
    );
  }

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
      <PageHeader title="Settings" sub="Changes save right away and apply to the next summary." />

      <div className="card">
        <h2>AI model</h2>
        <p className="muted">
          Used for automatic summaries of new uploads, for quizzes, and for manual summaries left on “Default”.
        </p>

        <div className="settings-grid">
          <label htmlFor="provider">Provider</label>
          <select id="provider" value={s.llm_provider}
                  onChange={(e) => save({ llm_provider: e.target.value as LLMSettings["llm_provider"] })}>
            {data.options.providers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.available}>
                {p.label}{p.available ? "" : " (not configured)"}
              </option>
            ))}
          </select>

          {s.llm_provider === "gemini" && (
            <>
              <span>Gemini models</span>
              <span className="muted">
                {data.options.gemini_models.join(" → ")}
                <br />Tried in this order. Set by <code>GEMINI_MODEL_CHAIN</code>.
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
              <label className="row" style={{ flexWrap: "nowrap" }}>
                <input id="fallback" type="checkbox" checked={s.claude_fallback_to_gemini}
                       onChange={(e) => save({ claude_fallback_to_gemini: e.target.checked })} />
                <span>Fall back to Gemini (otherwise the video waits and retries on Claude)</span>
              </label>
            </>
          )}
        </div>

        <p className="muted">
          Currently in use: <b>{data.effective.label}</b>. While YouTube transcript fetching is suspended,
          videos are summarized by Gemini straight from their URL whatever is selected here, because Claude
          can’t watch a video.
        </p>
      </div>

      <div className="card">
        <h2>Video length</h2>
        <p className="muted" id="min-duration-help">
          Videos shorter than this are skipped, including ones you submit yourself. 0 means no minimum.
        </p>
        <div className="settings-grid">
          <label htmlFor="min-duration">Minimum length (seconds)</label>
          <input id="min-duration" type="number" min={0} step={1} aria-describedby="min-duration-help"
                 defaultValue={s.min_duration_seconds}
                 onBlur={(e) => saveMinDuration(e.currentTarget, s.min_duration_seconds)}
                 onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Claude runner</h2>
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
          <p className="row" role="status" style={{ marginTop: 12 }}>
            <span className={`pill ${tone}`}>{health.reachable ? health.status : "unreachable"}</span>
            {days != null && <span className="muted">subscription token expires in {days} days</span>}
            {health.error && <span className="muted">{health.error}</span>}
          </p>
        )}
      </div>
    </>
  );
}
