"""On-demand actions: instant summarize (item 5 right-click), manual poll, and
system status (queue + backoff, for the UI)."""
import asyncio
import time

from fastapi import APIRouter, Depends, Form, HTTPException

from app import events, scheduler
from app.config import POLL_INTERVAL_MINUTES
from app.db import repos
from app.discovery import run_discovery
from app.llm import choice
from app.security import require_auth
from app.worker import worker
from app.youtube import fetcher, gate

router = APIRouter(tags=["actions"], dependencies=[Depends(require_auth)])

# Manual requests jump the queue but still pass through the global gate.
_MANUAL_PRIORITY = 10


@router.post("/summarize")
def summarize_now(url: str = Form(...), detail: int = Form(2), llm: str = Form("")):
    """`llm` optionally pins this request to a provider/model ("gemini",
    "claude:<model>"); empty = the current Settings choice when it runs. Optional
    so the browser extension keeps working unchanged."""
    video_id = fetcher.extract_video_id(url)
    if not video_id:
        raise HTTPException(status_code=400, detail="Invalid YouTube URL")
    if detail not in (1, 2, 3):
        raise HTTPException(status_code=400, detail="detail must be 1, 2, or 3")
    try:
        picked = choice.parse(llm)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    repos.upsert_video(video_id=video_id, url=url, status="queued")
    events.log("info", "api", f"manual summarize requested (detail {detail}"
               + (f", {picked.label}" if picked else "") + ")", video_id=video_id)
    spec = picked.spec if picked else None
    if not repos.expedite_pending_job(video_id, priority=_MANUAL_PRIORITY, detail_level=detail, llm=spec) \
            and not repos.has_pending_job(video_id):  # a running job is left alone
        repos.enqueue_job(video_id=video_id, scheduled_at=int(time.time()),
                          priority=_MANUAL_PRIORITY, detail_level=detail, send_email=True, llm=spec)
    worker.nudge()
    return {"status": "queued", "video_id": video_id, "detail": detail,
            "llm": picked.spec if picked else None, "backoff": gate.status()}


def _requeue(video_id: str, *, priority: int) -> bool:
    """Set a video back to 'queued' and enqueue a job if none is pending.
    Returns True if a new job was enqueued."""
    repos.set_video_status(video_id, "queued", "retry requested")
    events.log("info", "api", "retry requested", video_id=video_id)
    if repos.has_pending_job(video_id):
        return False
    repos.enqueue_job(video_id=video_id, scheduled_at=int(time.time()),
                      priority=priority, detail_level=2, send_email=True)
    return True


@router.post("/videos/{video_id}/retry")
def retry_video(video_id: str):
    """Re-queue a single failed video (e.g. after fixing the root cause)."""
    if not repos.get_video(video_id):
        raise HTTPException(status_code=404, detail="Video not found")
    enqueued = _requeue(video_id, priority=_MANUAL_PRIORITY)
    worker.nudge()
    return {"status": "queued", "video_id": video_id, "enqueued": enqueued}


@router.post("/videos/{video_id}/dismiss")
def dismiss_video(video_id: str):
    """Acknowledge a failed video so it drops out of the 'needs attention' list."""
    if not repos.dismiss_video(video_id):
        raise HTTPException(status_code=404, detail="No failed video to dismiss")
    events.log("info", "api", "failed video dismissed", video_id=video_id)
    return {"status": "dismissed", "video_id": video_id}


@router.post("/failures/retry")
def retry_failures():
    """Bulk re-queue every failed video. Spread out by the worker's own jitter."""
    failed = repos.list_videos(status="failed", limit=500)
    count = sum(1 for v in failed if _requeue(v["video_id"], priority=0))
    return {"status": "queued", "count": count, "total": len(failed)}


@router.post("/failures/dismiss")
def dismiss_failures():
    """Bulk acknowledge every failed video, clearing the 'needs attention' list."""
    return {"status": "dismissed", "count": repos.dismiss_failed()}


@router.delete("/queue/{video_id}")
def cancel_queued(video_id: str):
    """Remove a pending video from the processing queue. A job that's already
    running can't be cancelled mid-fetch."""
    if not repos.cancel_pending_job(video_id):
        raise HTTPException(
            status_code=404,
            detail="No pending job to remove (it may already be processing or done).",
        )
    events.log("info", "api", "removed from queue", video_id=video_id)
    return {"status": "removed", "video_id": video_id}


@router.post("/poll")
async def poll():
    """Trigger discovery immediately (v1-compatible). Fetches still spread out."""
    stats = await asyncio.to_thread(run_discovery)
    scheduler.record_discovery(stats)
    return {"status": "discovery_complete", **stats}


@router.post("/cooldown")
def start_cooldown(minutes: int = Form(...)):
    """Manually pause transcript fetching for a set number of minutes. RSS
    discovery keeps running as normal — only the worker (yt-dlp/transcripts)
    is paused, via the same gate the anti-bot backoff uses."""
    if minutes < 1 or minutes > gate.MAX_MANUAL_COOLDOWN_MINUTES:
        raise HTTPException(
            status_code=400,
            detail=f"minutes must be between 1 and {gate.MAX_MANUAL_COOLDOWN_MINUTES}",
        )
    blocked_until = gate.set_manual_cooldown(minutes)
    return {"status": "cooldown_set", "blocked_until": blocked_until, "backoff": gate.status()}


@router.delete("/cooldown")
def cancel_cooldown():
    """Resume transcript fetching immediately, clearing an active manual
    cooldown. Does not touch a real YouTube backoff window — that can only
    clear on its own timer or a clean success, so this never undoes anti-bot
    protection."""
    if not gate.is_manual_cooldown():
        raise HTTPException(status_code=409, detail="No manual cooldown is active")
    gate.clear_manual_cooldown()
    return {"status": "cooldown_cleared", "backoff": gate.status()}


# How stale the worker's heartbeat can get before we call it "stalled" in the
# UI. Generous: backoff checks re-loop every 60s at most, idle polls every 8s,
# and a single job (yt-dlp + LLM call) can legitimately take a couple minutes.
_WORKER_STALL_SECONDS = 600


@router.get("/status")
def status():
    """Queue + backoff plus the upcoming schedule: when the next channel scan
    runs and when each queued video is due to be processed."""
    now = int(time.time())
    next_poll = scheduler.next_poll_at()
    heartbeat_age = worker.seconds_since_heartbeat()
    worker_status = {
        "alive": worker.is_alive(),
        "seconds_since_heartbeat": heartbeat_age,
        "stalled": (not worker.is_alive())
        or (heartbeat_age is not None and heartbeat_age > _WORKER_STALL_SECONDS),
    }
    upcoming = [
        {
            "video_id": j["video_id"],
            "title": j["title"],
            "channel_name": j["channel_name"],
            "url": j["url"],
            "scheduled_at": j["scheduled_at"],
            "due_in_seconds": j["scheduled_at"] - now,
            "priority": j["priority"],
        }
        for j in repos.upcoming_jobs()
    ]
    return {
        "now": now,
        "queue": repos.job_queue_stats(),
        "backoff": gate.status(),
        "worker": worker_status,
        "poll_interval_minutes": POLL_INTERVAL_MINUTES,
        "next_poll_at": next_poll,
        "next_poll_in_seconds": (next_poll - now) if next_poll is not None else None,
        "upcoming": upcoming,
    }
