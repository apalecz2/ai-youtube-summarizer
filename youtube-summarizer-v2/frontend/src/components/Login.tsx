import { useState } from "react";
import { ApiError, api } from "../api";
import { useTitle } from "./ui";

export default function Login({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useTitle("Sign in");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.login(password);
      onLogin();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401
        ? "That password isn’t right."
        : `Couldn’t sign in: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center-page login">
      <img src="/favicon.svg" alt="" width="48" height="48" />
      <h1>YouTube Summarizer</h1>
      <p className="muted">Sign in to view your summaries.</p>
      <form className="card" onSubmit={submit}>
        <label className="field">
          <span className="label">Password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            autoFocus
            aria-invalid={!!error}
            aria-describedby="login-error"
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <button className="primary" disabled={busy || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        {error && <span id="login-error" className="error" role="alert">{error}</span>}
      </form>
    </main>
  );
}
