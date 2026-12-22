/**
 * Provider/model picker for a single request (e.g. beside the summarize URL box).
 * Value is an LLM spec: "" (use the Settings default), "gemini", "claude", or
 * "claude:<model>".
 */
import type { SettingsResponse } from "../types";

export default function LLMSelect({ value, onChange, settings }: {
  value: string;
  onChange: (spec: string) => void;
  settings: SettingsResponse | null;
}) {
  const claudeOk = settings?.options.providers.find((p) => p.id === "claude")?.available ?? false;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} title="Which AI summarizes this video" aria-label="Model">
      <option value="">Default{settings ? ` (${settings.effective.label})` : ""}</option>
      <option value="gemini">Gemini</option>
      {claudeOk && settings!.options.claude_models.map((m) => (
        <option key={m} value={`claude:${m}`}>Claude · {m}</option>
      ))}
    </select>
  );
}
