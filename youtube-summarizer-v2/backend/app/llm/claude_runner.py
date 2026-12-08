"""Client for the claude-runner service (POST /v1/run → `claude -p` on a subscription).

Text in, text out: the runner runs Claude with no tools in an empty temp dir, so
all it can do with our request is read the prompt + input and answer. Instructions
go in `prompt`, the (possibly huge) transcript in `input`.

Error mapping, so callers only see the provider-neutral exceptions:
  * 429 (plan usage / rate limit, with Retry-After) and 503 (all runner workers
    busy) -> provider.LLMRateLimited — the worker retries the job later.
  * anything else (401/403 key or profile, 413 too big, 502 run failed, 504
    timeout, connection errors) -> ClaudeRunnerError.
"""
from typing import Any, Optional

import requests

from app import config

_BUSY_RETRY_SECONDS = 60


class ClaudeRunnerError(RuntimeError):
    def __init__(self, message: str, status_code: Optional[int] = None,
                 retry_after: Optional[int] = None):
        super().__init__(message)
        self.status_code = status_code
        self.retry_after = retry_after

    @property
    def is_rate_limit(self) -> bool:
        return self.status_code in (429, 503)


def _headers() -> dict[str, str]:
    return {"X-Runner-Key": config.CLAUDE_RUNNER_KEY, "Content-Type": "application/json"}


def _detail(resp: requests.Response) -> str:
    try:
        body = resp.json()
        d = body.get("detail") or body.get("error") or body
        return str(d)[:500]
    except ValueError:
        return (resp.text or resp.reason or "")[:500]


def run(prompt: str, *, input: Optional[str] = None, model: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None) -> tuple[str, str, dict]:
    """Return (text, model_used, usage). Raises ClaudeRunnerError."""
    if not config.claude_configured():
        raise ClaudeRunnerError("Claude runner is not configured (CLAUDE_RUNNER_URL / CLAUDE_RUNNER_KEY)")
    payload: dict[str, Any] = {"profile": config.CLAUDE_RUNNER_PROFILE, "prompt": prompt}
    if input:
        payload["input"] = input
    if model:
        payload["model"] = model
    if metadata:
        payload["metadata"] = metadata
    try:
        resp = requests.post(f"{config.CLAUDE_RUNNER_URL}/v1/run", json=payload, headers=_headers(),
                             timeout=(10, config.CLAUDE_RUNNER_TIMEOUT_SECONDS))
    except requests.RequestException as e:
        raise ClaudeRunnerError(f"claude-runner unreachable: {type(e).__name__}: {e}") from e

    if resp.status_code != 200:
        retry_after: Optional[int] = None
        try:
            retry_after = int(float(resp.headers.get("Retry-After", "")))
        except ValueError:
            if resp.status_code == 503:
                retry_after = _BUSY_RETRY_SECONDS
        raise ClaudeRunnerError(f"claude-runner HTTP {resp.status_code}: {_detail(resp)}",
                                status_code=resp.status_code, retry_after=retry_after)

    body = resp.json()
    text = (body.get("result") or "").strip()
    if not text:
        raise ClaudeRunnerError(f"claude-runner returned an empty result (job {body.get('job_id')})")
    return text, body.get("model") or model or "claude", body.get("usage") or {}


def health() -> dict:
    """The runner's /healthz (no key needed), for the Settings page."""
    if not config.CLAUDE_RUNNER_URL:
        return {"reachable": False, "status": "not_configured"}
    try:
        resp = requests.get(f"{config.CLAUDE_RUNNER_URL}/healthz", timeout=5)
    except requests.RequestException as e:
        return {"reachable": False, "status": "unreachable", "error": f"{type(e).__name__}: {e}"[:300]}
    try:
        body = resp.json()
    except ValueError:
        body = {"raw": resp.text[:300]}
    return {"reachable": True, "http_status": resp.status_code,
            "status": body.get("status", "ok" if resp.ok else "error"), "detail": body}
