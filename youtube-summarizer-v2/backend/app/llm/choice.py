"""Which LLM to use: a live setting, overridable per job.

A choice is written as a short spec string so it can be stored on a job row and
sent from a form field:
  * "gemini"           — the Gemini model-fallback chain
  * "claude"           — Claude via claude-runner, the profile's default model
  * "claude:<model>"   — Claude via claude-runner, that model
An empty spec means "whatever Settings says right now".

Settings live in the DB (repos.get_settings), so changing them in the UI takes
effect on the very next LLM call — no restart.
"""
from dataclasses import dataclass
from typing import Any, Optional

from app import config
from app.db import repos

PROVIDERS = ("gemini", "claude")

# Setting keys + defaults.
DEFAULTS: dict[str, Any] = {
    "llm_provider": config.DEFAULT_LLM_PROVIDER if config.DEFAULT_LLM_PROVIDER in PROVIDERS else "gemini",
    "claude_model": config.CLAUDE_MODELS[0] if config.CLAUDE_MODELS else "",
    # If a Claude call fails (runner down, plan limit hit, …) retry it on Gemini
    # instead of holding/failing the job.
    "claude_fallback_to_gemini": True,
    # Not an LLM choice, but it shares this live-settings store. 0 = no minimum.
    "min_duration_seconds": config.MIN_DURATION_SECONDS,
}


@dataclass(frozen=True)
class LLMChoice:
    provider: str               # "gemini" | "claude"
    model: Optional[str] = None  # Claude model; None = runner profile default

    @property
    def spec(self) -> str:
        if self.provider == "claude" and self.model:
            return f"claude:{self.model}"
        return self.provider

    @property
    def label(self) -> str:
        if self.provider == "claude":
            return f"Claude ({self.model or 'default model'})"
        return "Gemini"


def settings() -> dict[str, Any]:
    return {**DEFAULTS, **{k: v for k, v in repos.get_settings().items() if k in DEFAULTS}}


def parse(spec: Optional[str]) -> Optional[LLMChoice]:
    """Spec string -> choice. None/"" -> None (use the setting). Raises ValueError
    on anything malformed so the API can 400 instead of a job failing later."""
    spec = (spec or "").strip()
    if not spec:
        return None
    provider, _, model = spec.partition(":")
    provider = provider.strip().lower()
    model = model.strip() or None
    if provider not in PROVIDERS:
        raise ValueError(f"unknown LLM provider {provider!r} (expected gemini or claude)")
    if provider == "gemini":
        return LLMChoice("gemini")
    if not config.claude_configured():
        raise ValueError("Claude isn't configured (set CLAUDE_RUNNER_URL and CLAUDE_RUNNER_KEY)")
    return LLMChoice("claude", model)


def current() -> LLMChoice:
    """The choice from Settings. Falls back to Gemini if Claude is selected but the
    runner isn't configured, so a missing env var can't stall the whole queue."""
    s = settings()
    if s["llm_provider"] == "claude" and config.claude_configured():
        return LLMChoice("claude", s["claude_model"] or None)
    return LLMChoice("gemini")


def resolve(spec_or_choice: "str | LLMChoice | None") -> LLMChoice:
    if isinstance(spec_or_choice, LLMChoice):
        return spec_or_choice
    try:
        return parse(spec_or_choice) or current()
    except ValueError:
        # A job pinned to Claude whose runner config has since vanished: use the setting.
        return current()


def fallback_enabled() -> bool:
    return bool(settings()["claude_fallback_to_gemini"])
