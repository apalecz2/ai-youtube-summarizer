"""Live app settings (the UI's Settings page). Which LLM does the work, and
the shortest video worth summarizing.

Saved to the DB and read on every use, so a change applies to the next
summary/quiz without a restart. Jobs pinned to a model (a manual summarize with a
model picked beside the URL) keep that model regardless.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app import config, events
from app.db import repos
from app.llm import choice, claude_runner
from app.llm.provider import MODELS as GEMINI_MODELS
from app.security import require_auth

router = APIRouter(tags=["settings"], dependencies=[Depends(require_auth)])


class SettingsUpdate(BaseModel):
    llm_provider: Optional[str] = None
    claude_model: Optional[str] = None
    claude_fallback_to_gemini: Optional[bool] = None
    min_duration_seconds: Optional[int] = None


def _view() -> dict:
    s = choice.settings()
    effective = choice.current()
    return {
        "settings": s,
        # What new work will actually use (Claude selected but not configured -> Gemini).
        "effective": {"spec": effective.spec, "label": effective.label},
        "options": {
            "providers": [
                {"id": "gemini", "label": "Gemini", "available": bool(config.GEMINI_API_KEY)},
                {"id": "claude", "label": "Claude (claude-runner)", "available": config.claude_configured()},
            ],
            "claude_models": config.CLAUDE_MODELS,
            "gemini_models": GEMINI_MODELS,
        },
        "claude_runner": {
            "configured": config.claude_configured(),
            "url": config.CLAUDE_RUNNER_URL or None,
            "profile": config.CLAUDE_RUNNER_PROFILE,
        },
    }


@router.get("/settings")
def get_settings():
    return _view()


@router.put("/settings")
def update_settings(body: SettingsUpdate):
    changes = body.model_dump(exclude_none=True)
    if "llm_provider" in changes:
        if changes["llm_provider"] not in choice.PROVIDERS:
            raise HTTPException(status_code=400, detail="llm_provider must be 'gemini' or 'claude'")
        if changes["llm_provider"] == "claude" and not config.claude_configured():
            raise HTTPException(status_code=400,
                                detail="Claude isn't configured: set CLAUDE_RUNNER_URL and CLAUDE_RUNNER_KEY")
    if "claude_model" in changes:
        # Free text is allowed (any `claude --model` value), but keep it sane.
        model = changes["claude_model"].strip()
        if len(model) > 100 or any(c.isspace() for c in model):
            raise HTTPException(status_code=400, detail="invalid claude_model")
        changes["claude_model"] = model
    if not 0 <= changes.get("min_duration_seconds", 0) <= config.MAX_DURATION_SECONDS:
        raise HTTPException(status_code=400,
                            detail=f"Minimum length must be between 0 and {config.MAX_DURATION_SECONDS} seconds")
    if changes:
        repos.set_settings(changes)
        events.log("info", "settings", "settings changed: "
                   + ", ".join(f"{k}={v}" for k, v in changes.items()))
    return _view()


@router.get("/settings/claude-health")
def claude_health():
    return claude_runner.health()
