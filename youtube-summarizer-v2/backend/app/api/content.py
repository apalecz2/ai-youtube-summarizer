"""Browsing + search + quizzes over stored summaries/transcripts (item 2)."""
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query

from app import search_query
from app.db import repos
from app.llm.quiz import generate_quiz
from app.security import require_auth

router = APIRouter(tags=["content"], dependencies=[Depends(require_auth)])


@router.get("/videos")
def list_videos(status: str | None = None, channel_id: str | None = None,
                limit: int = Query(50, le=200), offset: int = 0):
    return {"videos": repos.list_videos(status=status, channel_id=channel_id, limit=limit, offset=offset)}


@router.get("/videos/{video_id}")
def get_video(video_id: str):
    video = repos.get_video(video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Video not found")
    return {
        "video": video,
        "summary": repos.get_latest_summary(video_id),
        "transcript": repos.get_transcript(video_id),
        "quiz": repos.get_latest_quiz(video_id),
    }


@router.get("/summaries")
def list_summaries(limit: int = Query(50, le=200), offset: int = 0):
    return {"summaries": repos.list_summaries(limit=limit, offset=offset)}


@router.get("/summaries/{summary_id}")
def get_summary(summary_id: int):
    summary = repos.get_summary(summary_id)
    if not summary:
        raise HTTPException(status_code=404, detail="Summary not found")
    return summary


@router.get("/transcripts/{video_id}")
def get_transcript(video_id: str):
    transcript = repos.get_transcript(video_id)
    if not transcript:
        raise HTTPException(status_code=404, detail="Transcript not found")
    return transcript


@router.get("/search")
def search(q: str = Query(..., min_length=2), limit: int = Query(30, le=100)):
    """Legacy simple search (kept for API compatibility; the UI uses /library)."""
    parsed = search_query.parse(q)
    return {"query": q, "results": repos.search(parsed.match, limit=limit) if parsed.match else []}


_WITHIN_SECONDS = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400, "90d": 90 * 86400, "1y": 365 * 86400}


@router.get("/library")
def library(
    q: str = "",
    scope: list[Literal["title", "summary", "transcript"]] = Query(default=list(repos.LIBRARY_SOURCES)),
    channel: list[str] = Query(default=[]),
    date_field: Literal["summarized", "published"] = "summarized",
    within: Literal["24h", "7d", "30d", "90d", "1y"] | None = None,
    since: int | None = None,
    until: int | None = None,
    min_duration: int | None = Query(None, ge=0),
    max_duration: int | None = Query(None, ge=0),
    detail: int | None = Query(None, ge=1, le=3),
    has_quiz: bool | None = None,
    sort: Literal["relevance", "newest", "oldest", "published", "longest", "shortest", "title"] | None = None,
    limit: int = Query(30, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    """Browse + search summarized videos in one call.

    `q` supports: plain words (all must match, stemmed), "exact phrases",
    -excluded words, prefix* and a OR b. `scope` picks which of title (incl.
    channel name), summary and transcript are searched. Everything else is a
    filter. Defaults to relevance order when searching, newest otherwise.
    Matched text in `title_hl`/`snippet` is wrapped in ….
    """
    parsed = search_query.parse(q)
    if within:
        since = int(time.time()) - _WITHIN_SECONDS[within]
    result = repos.search_library(
        match=parsed.match, exclude=parsed.exclude, sources=tuple(scope), channels=channel,
        date_field=date_field, since=since, until=until,
        min_duration=min_duration, max_duration=max_duration,
        detail_level=detail, has_quiz=has_quiz,
        sort=sort or ("relevance" if parsed.match else "newest"),
        limit=limit, offset=offset,
    )
    return {"query": q, "terms": parsed.terms, **result}


@router.get("/library/facets")
def library_facets():
    return repos.library_facets()


@router.get("/videos/{video_id}/quiz")
def get_quiz(video_id: str):
    quiz = repos.get_latest_quiz(video_id)
    if not quiz:
        raise HTTPException(status_code=404, detail="No quiz yet")
    return quiz


@router.post("/videos/{video_id}/quiz")
def make_quiz(video_id: str, num_questions: int = Query(5, ge=1, le=15)):
    summary = repos.get_latest_summary(video_id)
    transcript = repos.get_transcript(video_id)
    if not summary and not transcript:
        raise HTTPException(status_code=400, detail="Nothing to quiz on yet (no summary/transcript).")
    try:
        questions, model = generate_quiz(
            summary=summary["summary_md"] if summary else "",
            transcript=transcript["text"] if transcript else None,
            num_questions=num_questions,
        )
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Quiz generation failed: {e}")
    repos.save_quiz(video_id, questions, model=model)
    return {"video_id": video_id, "model": model, "questions": questions}
