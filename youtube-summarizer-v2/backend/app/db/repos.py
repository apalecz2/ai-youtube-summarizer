"""Data-access functions. Thin wrappers around SQL so the rest of the app never
writes raw queries. Grouped by entity.
"""
import json
import time
from typing import Any, Optional

from app.db.database import db


def _now() -> int:
    return int(time.time())


# ── Channels ──────────────────────────────────────────────────
def add_channel(channel_id: str, title: Optional[str] = None,
                channel_name: Optional[str] = None) -> None:
    with db() as conn:
        conn.execute(
            "INSERT INTO channels (channel_id, title, channel_name) VALUES (?, ?, ?) "
            "ON CONFLICT(channel_id) DO UPDATE SET "
            "title=COALESCE(excluded.title, channels.title), "
            "channel_name=COALESCE(excluded.channel_name, channels.channel_name), "
            "active=1",
            (channel_id, title, channel_name),
        )


def remove_channel(channel_id: str) -> None:
    with db() as conn:
        conn.execute("DELETE FROM channels WHERE channel_id = ?", (channel_id,))


def get_channels(active_only: bool = True) -> list[dict]:
    with db() as conn:
        q = (
            "SELECT c.channel_id, c.title, c.added_at, c.active, "
            "COALESCE(c.channel_name, "
            " (SELECT v.channel_name FROM videos v "
            "  WHERE v.channel_id = c.channel_id AND v.channel_name IS NOT NULL "
            "  ORDER BY v.published_at DESC LIMIT 1)) AS channel_name "
            "FROM channels c"
        )
        if active_only:
            q += " WHERE c.active = 1"
        q += " ORDER BY c.added_at DESC"
        return [dict(r) for r in conn.execute(q).fetchall()]


def get_channel_ids(active_only: bool = True) -> list[str]:
    return [c["channel_id"] for c in get_channels(active_only)]


# ── Channel filters (v1 semantics) ────────────────────────────
def add_channel_filter(channel_id: str, value: str, field: str = "title",
                       match_type: str = "contains", action: str = "include") -> int:
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO channel_filters (channel_id, field, match_type, value, action) "
            "VALUES (?, ?, ?, ?, ?)",
            (channel_id, field, match_type, value, action),
        )
        return cur.lastrowid


def remove_channel_filter(filter_id: int) -> None:
    with db() as conn:
        conn.execute("DELETE FROM channel_filters WHERE id = ?", (filter_id,))


def get_channel_filters(channel_id: str) -> list[dict]:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, channel_id, field, match_type, value, action "
            "FROM channel_filters WHERE channel_id = ?",
            (channel_id,),
        ).fetchall()
        return [dict(r) for r in rows]


# ── Videos ────────────────────────────────────────────────────
def video_exists(video_id: str) -> bool:
    with db() as conn:
        return conn.execute("SELECT 1 FROM videos WHERE video_id = ?", (video_id,)).fetchone() is not None


def upsert_video(*, video_id: str, channel_id: Optional[str] = None, title: Optional[str] = None,
                 channel_name: Optional[str] = None, url: Optional[str] = None,
                 published_at: Optional[int] = None, status: str = "discovered") -> None:
    with db() as conn:
        conn.execute(
            """
            INSERT INTO videos (video_id, channel_id, title, channel_name, url, published_at, status)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(video_id) DO UPDATE SET
                channel_id   = COALESCE(excluded.channel_id, videos.channel_id),
                title        = COALESCE(excluded.title, videos.title),
                channel_name = COALESCE(excluded.channel_name, videos.channel_name),
                url          = COALESCE(excluded.url, videos.url),
                updated_at   = strftime('%s','now')
            """,
            (video_id, channel_id, title, channel_name, url, published_at, status),
        )


def set_video_status(video_id: str, status: str, skip_reason: Optional[str] = None) -> None:
    with db() as conn:
        conn.execute(
            "UPDATE videos SET status = ?, skip_reason = ?, updated_at = strftime('%s','now') WHERE video_id = ?",
            (status, skip_reason, video_id),
        )


def dismiss_video(video_id: str) -> bool:
    """Acknowledge a failed video: move it to 'dismissed' so it drops out of the
    'needs attention' list, while preserving skip_reason for later inspection.
    Only acts on currently-failed videos. Returns True if a row changed."""
    with db() as conn:
        cur = conn.execute(
            "UPDATE videos SET status='dismissed', updated_at=strftime('%s','now') "
            "WHERE video_id = ? AND status = 'failed'",
            (video_id,),
        )
        return cur.rowcount > 0


def dismiss_failed() -> int:
    """Dismiss every failed video at once. Returns how many were dismissed."""
    with db() as conn:
        cur = conn.execute(
            "UPDATE videos SET status='dismissed', updated_at=strftime('%s','now') WHERE status='failed'"
        )
        return cur.rowcount


def update_video_metadata(video_id: str, *, title: Optional[str] = None,
                          channel_name: Optional[str] = None, duration: Optional[int] = None) -> None:
    with db() as conn:
        conn.execute(
            """UPDATE videos SET
                 title        = COALESCE(?, title),
                 channel_name = COALESCE(?, channel_name),
                 duration     = COALESCE(?, duration),
                 updated_at   = strftime('%s','now')
               WHERE video_id = ?""",
            (title, channel_name, duration, video_id),
        )


def get_video(video_id: str) -> Optional[dict]:
    with db() as conn:
        row = conn.execute("SELECT * FROM videos WHERE video_id = ?", (video_id,)).fetchone()
        return dict(row) if row else None


def list_videos(*, status: Optional[str] = None, channel_id: Optional[str] = None,
                limit: int = 50, offset: int = 0) -> list[dict]:
    clauses, params = [], []
    if status:
        clauses.append("status = ?")
        params.append(status)
    if channel_id:
        clauses.append("channel_id = ?")
        params.append(channel_id)
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    params.extend([limit, offset])
    with db() as conn:
        rows = conn.execute(
            f"SELECT * FROM videos{where} ORDER BY discovered_at DESC LIMIT ? OFFSET ?", params
        ).fetchall()
        return [dict(r) for r in rows]


# ── Transcripts ───────────────────────────────────────────────
def save_transcript(video_id: str, text: str, lang: Optional[str] = None, source: Optional[str] = None) -> None:
    with db() as conn:
        conn.execute(
            "INSERT INTO transcripts (video_id, lang, source, text) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(video_id) DO UPDATE SET text=excluded.text, lang=excluded.lang, "
            "source=excluded.source, fetched_at=strftime('%s','now')",
            (video_id, lang, source, text),
        )


def get_transcript(video_id: str) -> Optional[dict]:
    with db() as conn:
        row = conn.execute("SELECT * FROM transcripts WHERE video_id = ?", (video_id,)).fetchone()
        return dict(row) if row else None


# ── Summaries ─────────────────────────────────────────────────
def save_summary(video_id: str, summary_md: str, detail_level: int = 2, model: Optional[str] = None) -> int:
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO summaries (video_id, detail_level, model, summary_md) VALUES (?, ?, ?, ?)",
            (video_id, detail_level, model, summary_md),
        )
        return cur.lastrowid


def get_summary(summary_id: int) -> Optional[dict]:
    with db() as conn:
        row = conn.execute("SELECT * FROM summaries WHERE id = ?", (summary_id,)).fetchone()
        return dict(row) if row else None


def get_latest_summary(video_id: str) -> Optional[dict]:
    with db() as conn:
        row = conn.execute(
            "SELECT * FROM summaries WHERE video_id = ? ORDER BY created_at DESC LIMIT 1", (video_id,)
        ).fetchone()
        return dict(row) if row else None


def list_summaries(*, limit: int = 50, offset: int = 0) -> list[dict]:
    """Latest summary per video, joined with video metadata, newest first."""
    with db() as conn:
        rows = conn.execute(
            """
            SELECT s.id, s.video_id, s.detail_level, s.model, s.created_at,
                   v.title, v.channel_name, v.url, v.duration
            FROM summaries s
            JOIN (
                SELECT video_id, MAX(created_at) AS mx FROM summaries GROUP BY video_id
            ) latest ON latest.video_id = s.video_id AND latest.mx = s.created_at
            JOIN videos v ON v.video_id = s.video_id
            ORDER BY s.created_at DESC LIMIT ? OFFSET ?
            """,
            (limit, offset),
        ).fetchall()
        return [dict(r) for r in rows]


# ── Quizzes ───────────────────────────────────────────────────
def save_quiz(video_id: str, questions: list[dict], model: Optional[str] = None) -> int:
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO quizzes (video_id, model, questions_json) VALUES (?, ?, ?)",
            (video_id, model, json.dumps(questions)),
        )
        return cur.lastrowid


def get_latest_quiz(video_id: str) -> Optional[dict]:
    with db() as conn:
        row = conn.execute(
            "SELECT * FROM quizzes WHERE video_id = ? ORDER BY created_at DESC LIMIT 1", (video_id,)
        ).fetchone()
        if not row:
            return None
        d = dict(row)
        d["questions"] = json.loads(d.pop("questions_json"))
        return d


# ── Search (FTS5) ─────────────────────────────────────────────
def search(query: str, limit: int = 30) -> list[dict]:
    """Full-text search over summaries and transcripts. Returns one row per video
    with a snippet and which source(s) matched."""
    with db() as conn:
        rows = conn.execute(
            """
            WITH hits AS (
                SELECT video_id, 'summary' AS source,
                       snippet(summaries_fts, 1, '[', ']', ' … ', 12) AS snippet,
                       bm25(summaries_fts) AS rank
                FROM summaries_fts WHERE summaries_fts MATCH ?
                UNION ALL
                SELECT video_id, 'transcript' AS source,
                       snippet(transcripts_fts, 1, '[', ']', ' … ', 12) AS snippet,
                       bm25(transcripts_fts) AS rank
                FROM transcripts_fts WHERE transcripts_fts MATCH ?
            )
            SELECT h.video_id, MIN(h.rank) AS rank,
                   GROUP_CONCAT(DISTINCT h.source) AS sources,
                   (SELECT snippet FROM hits h2 WHERE h2.video_id = h.video_id ORDER BY rank LIMIT 1) AS snippet,
                   v.title, v.channel_name, v.url
            FROM hits h JOIN videos v ON v.video_id = h.video_id
            GROUP BY h.video_id
            ORDER BY rank ASC
            LIMIT ?
            """,
            (query, query, limit),
        ).fetchall()
        return [dict(r) for r in rows]


# ── Library (filtered/sorted browse + full-text search) ───────
# Highlight markers for matched terms: control characters can't collide with
# real title/summary text (titles often contain "[4K]"-style brackets).
HL_OPEN, HL_CLOSE = "\x02", "\x03"

LIBRARY_SOURCES = ("title", "summary", "transcript")

# How much a hit in each source counts towards relevance (bm25 is negative;
# more negative = better). A title hit is a much stronger signal than one
# passing mention in a 2-hour transcript.
_SOURCE_WEIGHT = {"title": 3.0, "summary": 1.5, "transcript": 1.0}

_LIBRARY_SORTS = {
    "relevance": "m.rank ASC, s.created_at DESC",
    "newest": "s.created_at DESC",
    "oldest": "s.created_at ASC",
    "published": "COALESCE(v.published_at, s.created_at) DESC",
    "longest": "v.duration IS NULL, v.duration DESC",
    "shortest": "v.duration IS NULL, v.duration ASC",
    "title": "v.title IS NULL, v.title COLLATE NOCASE ASC",
}


def _source_hits_sql(sources: tuple[str, ...]) -> str:
    """UNION of (video_id, source, rank) for every scoped source matching `:q`.
    Callers must wrap it in a MATERIALIZED CTE: if SQLite flattens a
    single-branch hit set into the outer query, bm25() raises "unable to use
    function bm25 in the requested context"."""
    sel = []
    if "title" in sources:
        sel.append(
            "SELECT (SELECT video_id FROM videos v2 WHERE v2.rowid = videos_fts.rowid) AS video_id, "
            f"'title' AS source, bm25(videos_fts, 4.0, 1.0) * {_SOURCE_WEIGHT['title']} AS rank "
            "FROM videos_fts WHERE videos_fts MATCH :q"
        )
    if "summary" in sources:
        sel.append(
            f"SELECT video_id, 'summary' AS source, bm25(summaries_fts) * {_SOURCE_WEIGHT['summary']} AS rank "
            "FROM summaries_fts WHERE summaries_fts MATCH :q AND rowid IN (SELECT sid FROM latest)"
        )
    if "transcript" in sources:
        sel.append(
            f"SELECT video_id, 'transcript' AS source, bm25(transcripts_fts) * {_SOURCE_WEIGHT['transcript']} AS rank "
            "FROM transcripts_fts WHERE transcripts_fts MATCH :q"
        )
    return " UNION ALL ".join(sel)


def search_library(*, match: Optional[str] = None, exclude: Optional[str] = None,
                   sources: tuple[str, ...] = LIBRARY_SOURCES,
                   channels: Optional[list[str]] = None,
                   date_field: str = "summarized", since: Optional[int] = None, until: Optional[int] = None,
                   min_duration: Optional[int] = None, max_duration: Optional[int] = None,
                   detail_level: Optional[int] = None, has_quiz: Optional[bool] = None,
                   sort: str = "newest", limit: int = 30, offset: int = 0) -> dict:
    """One row per summarized video (its latest summary), filtered, sorted and
    paginated. `match`/`exclude` are pre-built FTS5 expressions (see
    app.search_query) searched across `sources`. Returns {total, results}."""
    sources = tuple(s for s in sources if s in LIBRARY_SOURCES) or LIBRARY_SOURCES
    params: dict = {"limit": limit, "offset": offset}

    ctes = ["latest AS (SELECT video_id, MAX(id) AS sid FROM summaries GROUP BY video_id)"]
    joins = ""
    where: list[str] = []

    if match:
        params["q"] = match
        ctes.append(f"hits AS MATERIALIZED ({_source_hits_sql(sources)})")
        ctes.append(
            "matched AS (SELECT video_id, SUM(rank) AS rank, GROUP_CONCAT(DISTINCT source) AS sources "
            "FROM hits GROUP BY video_id)"
        )
        joins = "JOIN matched m ON m.video_id = l.video_id"
    if exclude:
        # Same hit set, bound to the exclusion expression instead of :q. A video
        # is dropped if *any* scoped source mentions an excluded term.
        ctes.append(f"excluded AS MATERIALIZED ({_source_hits_sql(sources).replace(':q', ':x')})")
        params["x"] = exclude
        where.append("l.video_id NOT IN (SELECT video_id FROM excluded)")

    if channels:
        names = [c for c in channels if c]
        if names:
            ph = ", ".join(f":ch{i}" for i in range(len(names)))
            where.append(f"v.channel_name IN ({ph})")
            params.update({f"ch{i}": n for i, n in enumerate(names)})
    date_col = "v.published_at" if date_field == "published" else "s.created_at"
    if since is not None:
        where.append(f"{date_col} >= :since")
        params["since"] = since
    if until is not None:
        where.append(f"{date_col} < :until")
        params["until"] = until
    if min_duration is not None:
        where.append("v.duration >= :mind")
        params["mind"] = min_duration
    if max_duration is not None:
        where.append("v.duration < :maxd")
        params["maxd"] = max_duration
    if detail_level is not None:
        where.append("s.detail_level = :detail")
        params["detail"] = detail_level
    if has_quiz is not None:
        where.append(("" if has_quiz else "NOT ") + "EXISTS (SELECT 1 FROM quizzes qz WHERE qz.video_id = l.video_id)")

    if sort == "relevance" and not match:
        sort = "newest"
    order = _LIBRARY_SORTS.get(sort, _LIBRARY_SORTS["newest"])

    sql = f"""
        WITH {", ".join(ctes)}
        SELECT s.id, s.video_id, s.detail_level, s.model, s.created_at,
               v.title, v.channel_name, v.channel_id, v.url, v.duration, v.published_at,
               {"m.rank, m.sources," if match else "NULL AS rank, NULL AS sources,"}
               EXISTS (SELECT 1 FROM quizzes qz WHERE qz.video_id = l.video_id) AS has_quiz,
               COUNT(*) OVER () AS total
        FROM latest l
        JOIN summaries s ON s.id = l.sid
        JOIN videos v ON v.video_id = l.video_id
        {joins}
        {("WHERE " + " AND ".join(where)) if where else ""}
        ORDER BY {order}
        LIMIT :limit OFFSET :offset
    """
    with db() as conn:
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
        total = rows[0]["total"] if rows else (_count_only(conn, sql, params) if offset else 0)
        for r in rows:
            r.pop("total", None)
            r["has_quiz"] = bool(r["has_quiz"])
            r["sources"] = r["sources"].split(",") if r["sources"] else []
            r["title_hl"] = None
            r["snippet"] = None
            r["snippet_source"] = None
        if match and rows:
            _attach_highlights(conn, rows, match)
    return {"total": total, "results": rows}


def _count_only(conn, sql: str, params: dict) -> int:
    """Total when the requested page is past the end (so the window count is absent)."""
    p = dict(params, limit=1, offset=0)
    row = conn.execute(sql, p).fetchone()
    return row["total"] if row else 0


def _attach_highlights(conn, rows: list[dict], match: str) -> None:
    """Fill title_hl + snippet for just the page being returned (snippet() is
    the expensive part of FTS, so it's never run over the whole hit set)."""
    by_vid = {r["video_id"]: r for r in rows}
    vids = list(by_vid)
    ph = ", ".join("?" for _ in vids)

    for vid, hl in conn.execute(
        f"SELECT v.video_id, highlight(videos_fts, 0, ?, ?) FROM videos_fts "
        f"JOIN videos v ON v.rowid = videos_fts.rowid "
        f"WHERE videos_fts MATCH ? AND v.video_id IN ({ph})",
        (HL_OPEN, HL_CLOSE, match, *vids),
    ):
        if hl and HL_OPEN in hl:
            by_vid[vid]["title_hl"] = hl

    # Prefer a summary snippet (it's what the user is looking for); fall back
    # to the transcript so "matched in transcript" results still show context.
    sids = [r["id"] for r in rows]
    for vid, snip in conn.execute(
        f"SELECT video_id, snippet(summaries_fts, 1, ?, ?, ' … ', 24) FROM summaries_fts "
        f"WHERE summaries_fts MATCH ? AND rowid IN ({', '.join('?' for _ in sids)})",
        (HL_OPEN, HL_CLOSE, match, *sids),
    ):
        by_vid[vid]["snippet"], by_vid[vid]["snippet_source"] = snip, "summary"

    need = [v for v in vids if by_vid[v]["snippet"] is None]
    if need:
        for vid, snip in conn.execute(
            f"SELECT video_id, snippet(transcripts_fts, 1, ?, ?, ' … ', 24) FROM transcripts_fts "
            f"WHERE transcripts_fts MATCH ? AND rowid IN "
            f"(SELECT rowid FROM transcripts WHERE video_id IN ({', '.join('?' for _ in need)}))",
            (HL_OPEN, HL_CLOSE, match, *need),
        ):
            by_vid[vid]["snippet"], by_vid[vid]["snippet_source"] = snip, "transcript"


def library_facets() -> dict:
    """Filter options with counts, over every summarized video."""
    with db() as conn:
        base = ("FROM (SELECT video_id, MAX(id) AS sid FROM summaries GROUP BY video_id) l "
                "JOIN summaries s ON s.id = l.sid JOIN videos v ON v.video_id = l.video_id")
        channels = [dict(r) for r in conn.execute(
            f"SELECT v.channel_name AS name, COUNT(*) AS count, MAX(s.created_at) AS latest {base} "
            "WHERE v.channel_name IS NOT NULL GROUP BY v.channel_name ORDER BY v.channel_name COLLATE NOCASE"
        )]
        detail = {r[0]: r[1] for r in conn.execute(
            f"SELECT s.detail_level, COUNT(*) {base} GROUP BY s.detail_level"
        )}
        total = conn.execute(f"SELECT COUNT(*) {base}").fetchone()[0]
    return {"total": total, "channels": channels, "detail_levels": detail}


# ── Fetch jobs (the work queue) ───────────────────────────────
def enqueue_job(*, video_id: str, scheduled_at: int, job_type: str = "transcript",
                priority: int = 0, detail_level: int = 2, send_email: bool = True,
                llm: Optional[str] = None) -> int:
    """`llm` pins the job to a provider/model ("gemini", "claude:<model>"); None
    means whatever Settings says when the job runs."""
    with db() as conn:
        cur = conn.execute(
            """INSERT INTO fetch_jobs (video_id, job_type, priority, scheduled_at, detail_level, send_email, llm)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (video_id, job_type, priority, scheduled_at, detail_level, 1 if send_email else 0, llm),
        )
        return cur.lastrowid


# ── Settings (live, edited from the UI) ───────────────────────
def get_settings() -> dict[str, Any]:
    with db() as conn:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
    out: dict[str, Any] = {}
    for r in rows:
        try:
            out[r["key"]] = json.loads(r["value"])
        except (TypeError, ValueError):
            continue
    return out


def set_settings(values: dict[str, Any]) -> None:
    with db() as conn:
        conn.executemany(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [(k, json.dumps(v)) for k, v in values.items()],
        )


def claim_due_job(now: Optional[int] = None, exclude_video_id: Optional[str] = None) -> Optional[dict]:
    """Atomically grab the next due pending job and mark it 'running'.
    Returns None if nothing is due. Highest priority, then earliest scheduled.
    `exclude_video_id` skips one video (the held first failure of a block check)."""
    now = now or _now()
    with db() as conn:
        row = conn.execute(
            """SELECT * FROM fetch_jobs
               WHERE status = 'pending' AND scheduled_at <= ?
                 AND (? IS NULL OR video_id != ?)
               ORDER BY priority DESC, scheduled_at ASC LIMIT 1""",
            (now, exclude_video_id, exclude_video_id),
        ).fetchone()
        if not row:
            return None
        conn.execute(
            "UPDATE fetch_jobs SET status='running', attempts=attempts+1 WHERE id=?", (row["id"],)
        )
        return dict(row)


def claim_pending_job_for_video(video_id: str) -> Optional[dict]:
    """Claim a specific video's pending job right now, regardless of its schedule."""
    with db() as conn:
        row = conn.execute(
            "SELECT * FROM fetch_jobs WHERE video_id = ? AND status = 'pending' ORDER BY id LIMIT 1",
            (video_id,),
        ).fetchone()
        if not row:
            return None
        conn.execute("UPDATE fetch_jobs SET status='running', attempts=attempts+1 WHERE id=?", (row["id"],))
        return dict(row)


def hold_job(job_id: int, reason: str) -> None:
    """Put a job back to pending without charging an attempt (the failure wasn't
    its fault) and note why in last_error."""
    with db() as conn:
        conn.execute(
            "UPDATE fetch_jobs SET status='pending', attempts=MAX(0, attempts-1), last_error=? WHERE id=?",
            (reason, job_id),
        )


def complete_job(job_id: int) -> None:
    with db() as conn:
        conn.execute("UPDATE fetch_jobs SET status='done', last_error=NULL WHERE id=?", (job_id,))


def fail_job(job_id: int, error: str) -> None:
    with db() as conn:
        conn.execute("UPDATE fetch_jobs SET status='failed', last_error=? WHERE id=?", (error, job_id))


def reschedule_job(job_id: int, scheduled_at: int, error: Optional[str] = None) -> None:
    """Put a job back to pending for a later time (used on transient errors / retry-later)."""
    with db() as conn:
        conn.execute(
            "UPDATE fetch_jobs SET status='pending', scheduled_at=?, last_error=? WHERE id=?",
            (scheduled_at, error, job_id),
        )


def reschedule_after_block(job_id: int, scheduled_at: int) -> None:
    """Reschedule a job that hit a global YouTube block. The block isn't the job's
    fault, so refund the attempt that claim_due_job charged for it."""
    with db() as conn:
        conn.execute(
            "UPDATE fetch_jobs SET status='pending', scheduled_at=?, "
            "attempts=MAX(0, attempts-1), last_error='blocked: backing off' WHERE id=?",
            (scheduled_at, job_id),
        )


def requeue_interrupted_jobs() -> int:
    """Startup recovery: the worker is single-process, so any job still 'running'
    when the app boots was interrupted by a restart/crash and would otherwise stay
    stuck forever (it blocks re-enqueueing too). Put those jobs back to pending and
    their videos from 'fetching' back to 'queued'. The attempt already charged by
    claim_due_job is kept, so a video that keeps crashing the app still runs out of
    retries. Returns the number of jobs recovered."""
    with db() as conn:
        rows = conn.execute("SELECT id, video_id FROM fetch_jobs WHERE status='running'").fetchall()
        if not rows:
            return 0
        conn.execute(
            "UPDATE fetch_jobs SET status='pending', scheduled_at=?, "
            "last_error='interrupted by restart' WHERE status='running'",
            (_now(),),
        )
        conn.executemany(
            "UPDATE videos SET status='queued', updated_at=strftime('%s','now') "
            "WHERE video_id=? AND status='fetching'",
            [(r["video_id"],) for r in rows],
        )
        return len(rows)


def respread_overdue_jobs(*, avg_gap_seconds: int, max_total_seconds: int,
                          now: Optional[int] = None) -> tuple[int, int]:
    """Re-time every overdue background job (priority 0) so they come due one at a
    time instead of all at once. Used when fetching resumes after a pause/backoff.

    Jobs keep their original order (oldest first) and get consecutive slots whose
    gaps are random between 50% and 150% of `avg_gap_seconds` — evenly spread, so
    unlike independent random times they can't cluster into a burst. If that would
    run past `max_total_seconds`, the gap shrinks to fit. Manual (priority > 0) jobs
    keep their time — the user asked for those. Returns (jobs rescheduled, span in
    seconds covered)."""
    import random
    now = now or _now()
    with db() as conn:
        rows = conn.execute(
            "SELECT id FROM fetch_jobs WHERE status='pending' AND priority=0 AND scheduled_at <= ? "
            "ORDER BY scheduled_at ASC, id ASC",
            (now,),
        ).fetchall()
        if not rows:
            return 0, 0
        avg = max(1, min(avg_gap_seconds, max_total_seconds // len(rows)))
        t = now + random.randint(0, avg)  # first one soon-ish, but not instantly
        updates = []
        for r in rows:
            updates.append((t, r["id"]))
            t += random.randint(avg // 2, avg + avg // 2)
        conn.executemany("UPDATE fetch_jobs SET scheduled_at=? WHERE id=?", updates)
        return len(rows), updates[-1][0] - now


def prune_jobs(keep_done_after: int) -> int:
    """Delete done/failed jobs older than a cutoff epoch. Returns rows removed."""
    with db() as conn:
        cur = conn.execute(
            "DELETE FROM fetch_jobs WHERE status IN ('done','failed') AND created_at < ?",
            (keep_done_after,),
        )
        return cur.rowcount


def expedite_pending_job(video_id: str, *, priority: int, detail_level: int, llm: Optional[str]) -> bool:
    """A manual request for a video that already has a pending (e.g. discovered,
    scheduled for later) job: make that job due now with the request's settings."""
    with db() as conn:
        return conn.execute(
            """UPDATE fetch_jobs SET scheduled_at=?, priority=MAX(priority, ?), detail_level=?, send_email=1, llm=?
               WHERE video_id=? AND status='pending'""",
            (_now(), priority, detail_level, llm, video_id),
        ).rowcount > 0


def has_pending_job(video_id: str) -> bool:
    with db() as conn:
        return conn.execute(
            "SELECT 1 FROM fetch_jobs WHERE video_id=? AND status IN ('pending','running')",
            (video_id,),
        ).fetchone() is not None


def upcoming_jobs(limit: int = 100) -> list[dict]:
    """Pending jobs joined with their video info, in the order the worker will
    claim them (highest priority first, then earliest scheduled). Used to show
    when each video is expected to be processed."""
    with db() as conn:
        rows = conn.execute(
            """SELECT j.id, j.video_id, j.scheduled_at, j.priority, j.attempts,
                      v.title, v.channel_name, v.url
               FROM fetch_jobs j
               LEFT JOIN videos v ON v.video_id = j.video_id
               WHERE j.status = 'pending'
               ORDER BY j.priority DESC, j.scheduled_at ASC
               LIMIT ?""",
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]


def cancel_pending_job(video_id: str) -> bool:
    """Remove a video's pending job(s) from the queue and mark the video
    'cancelled'. Deliberately does NOT touch a job already 'running' in the
    worker (it's mid-fetch in a thread). Returns True if a pending job was
    removed. The video row stays, so discovery won't re-queue it on the next
    scan — use 'Summarize now' to re-queue it intentionally."""
    with db() as conn:
        cur = conn.execute(
            "DELETE FROM fetch_jobs WHERE video_id = ? AND status = 'pending'",
            (video_id,),
        )
        if cur.rowcount == 0:
            return False
        conn.execute(
            "UPDATE videos SET status='cancelled', skip_reason='removed from queue', "
            "updated_at=strftime('%s','now') WHERE video_id = ?",
            (video_id,),
        )
        return True


def job_queue_stats() -> dict[str, int]:
    with db() as conn:
        rows = conn.execute("SELECT status, COUNT(*) AS n FROM fetch_jobs GROUP BY status").fetchall()
        return {r["status"]: r["n"] for r in rows}


# ── Rate limit / backoff state (item 6) ───────────────────────
def get_rate_limit_state() -> dict:
    with db() as conn:
        row = conn.execute("SELECT * FROM rate_limit_state WHERE id = 1").fetchone()
        return dict(row)


def set_rate_limit_state(*, blocked_until: int, backoff_level: int, last_block_at: Optional[int] = None) -> None:
    with db() as conn:
        conn.execute(
            "UPDATE rate_limit_state SET blocked_until=?, backoff_level=?, "
            "last_block_at=COALESCE(?, last_block_at), manual=0 WHERE id=1",
            (blocked_until, backoff_level, last_block_at),
        )


def mark_success() -> None:
    """Clear backoff after a clean YouTube call."""
    with db() as conn:
        conn.execute(
            "UPDATE rate_limit_state SET backoff_level=0, blocked_until=0, manual=0, "
            "suspect_video_id=NULL, suspect_at=NULL, last_success_at=strftime('%s','now') WHERE id=1"
        )


# ── Event log + diagnostics (System page) ─────────────────────
def add_event(level: str, source: str, message: str, *, video_id: Optional[str] = None,
              job_id: Optional[int] = None) -> None:
    with db() as conn:
        conn.execute(
            "INSERT INTO events (level, source, message, video_id, job_id) VALUES (?, ?, ?, ?, ?)",
            (level, source, message[:2000], video_id, job_id),
        )


def list_events(*, limit: int = 200, before_id: Optional[int] = None, level: Optional[str] = None,
                source: Optional[str] = None, video_id: Optional[str] = None,
                q: Optional[str] = None) -> list[dict]:
    """Newest first. `level` is a minimum: 'warn' returns warn+error."""
    where, args = [], []
    if before_id:
        where.append("id < ?"); args.append(before_id)
    if level == "warn":
        where.append("level IN ('warn','error')")
    elif level == "error":
        where.append("level = 'error'")
    if source:
        where.append("source = ?"); args.append(source)
    if video_id:
        where.append("video_id = ?"); args.append(video_id)
    if q:
        where.append("message LIKE ?"); args.append(f"%{q}%")
    sql = "SELECT * FROM events" + (" WHERE " + " AND ".join(where) if where else "") \
        + " ORDER BY id DESC LIMIT ?"
    with db() as conn:
        return [dict(r) for r in conn.execute(sql, (*args, limit)).fetchall()]


def prune_events(keep: int) -> int:
    with db() as conn:
        cur = conn.execute(
            "DELETE FROM events WHERE id <= (SELECT COALESCE(MAX(id), 0) FROM events) - ?", (keep,)
        )
        return cur.rowcount


def list_jobs(*, status: Optional[str] = None, limit: int = 100) -> list[dict]:
    """Jobs joined with their video, most recently created first."""
    sql = """SELECT j.*, v.title, v.channel_name, v.status AS video_status, v.url
             FROM fetch_jobs j LEFT JOIN videos v ON v.video_id = j.video_id"""
    args: list[Any] = []
    if status:
        sql += " WHERE j.status = ?"; args.append(status)
    sql += " ORDER BY j.id DESC LIMIT ?"; args.append(limit)
    with db() as conn:
        return [dict(r) for r in conn.execute(sql, args).fetchall()]


def jobs_for_video(video_id: str) -> list[dict]:
    with db() as conn:
        return [dict(r) for r in conn.execute(
            "SELECT * FROM fetch_jobs WHERE video_id = ? ORDER BY id DESC", (video_id,)).fetchall()]


def video_status_counts() -> dict[str, int]:
    with db() as conn:
        return {r["status"]: r["n"] for r in conn.execute(
            "SELECT status, COUNT(*) AS n FROM videos GROUP BY status").fetchall()}


def table_counts() -> dict[str, int]:
    tables = ("channels", "channel_filters", "videos", "transcripts", "summaries",
              "quizzes", "fetch_jobs", "events")
    with db() as conn:
        return {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in tables}


def find_inconsistencies(*, now: Optional[int] = None, running_stale_seconds: int = 1800,
                         ignore_job_id: Optional[int] = None) -> dict[str, list[dict]]:
    """Rows whose state doesn't add up — the kind of thing that silently wedges the
    queue. Each key is a check name; empty list = healthy."""
    now = now or _now()
    q = {
        # 'running' with no worker progress for a long time (orphaned by a restart).
        "stale_running_jobs": (
            """SELECT j.id, j.video_id, j.attempts, j.created_at, v.title
               FROM fetch_jobs j LEFT JOIN videos v USING(video_id)
               WHERE j.status='running' AND j.id != ?
                 AND COALESCE((SELECT updated_at FROM videos WHERE video_id=j.video_id), j.created_at) < ?""",
            (ignore_job_id or -1, now - running_stale_seconds)),
        # Video says it's being fetched but no job is running.
        "fetching_without_job": (
            """SELECT v.video_id, v.title, v.updated_at FROM videos v
               WHERE v.status='fetching'
                 AND NOT EXISTS (SELECT 1 FROM fetch_jobs j WHERE j.video_id=v.video_id AND j.status='running')""",
            ()),
        # Video says queued but nothing will ever pick it up.
        "queued_without_job": (
            """SELECT v.video_id, v.title, v.updated_at FROM videos v
               WHERE v.status='queued' AND v.updated_at < ?
                 AND NOT EXISTS (SELECT 1 FROM fetch_jobs j WHERE j.video_id=v.video_id AND j.status IN ('pending','running'))""",
            (now - 60,)),
        # Pending/running jobs pointing at a video that is already finished.
        "job_for_finished_video": (
            """SELECT j.id, j.video_id, j.status AS job_status, v.status AS video_status, v.title
               FROM fetch_jobs j JOIN videos v USING(video_id)
               WHERE j.status IN ('pending','running') AND v.status IN ('summarized','skipped','cancelled','dismissed')""",
            ()),
        # Pending jobs overdue by a lot (worker stalled/blocked, or clock issue).
        "overdue_pending_jobs": (
            """SELECT j.id, j.video_id, j.scheduled_at, j.last_error, v.title
               FROM fetch_jobs j LEFT JOIN videos v USING(video_id)
               WHERE j.status='pending' AND j.scheduled_at < ?""",
            (now - 3600,)),
    }
    with db() as conn:
        return {name: [dict(r) for r in conn.execute(sql, args).fetchall()]
                for name, (sql, args) in q.items()}


def requeue_stale_jobs(*, running_stale_seconds: int = 1800, ignore_job_id: Optional[int] = None) -> int:
    """Manual 'fix stuck jobs': like requeue_interrupted_jobs but only touches
    running jobs that have shown no progress for a while, and never the job the
    worker is actively on."""
    stale = find_inconsistencies(running_stale_seconds=running_stale_seconds,
                                 ignore_job_id=ignore_job_id)["stale_running_jobs"]
    with db() as conn:
        for j in stale:
            conn.execute("UPDATE fetch_jobs SET status='pending', scheduled_at=?, "
                         "last_error='requeued: was stuck running' WHERE id=?", (_now(), j["id"]))
            conn.execute("UPDATE videos SET status='queued', updated_at=strftime('%s','now') "
                         "WHERE video_id=? AND status='fetching'", (j["video_id"],))
    return len(stale)


def recent_status_counts(since: int) -> dict[str, int]:
    """Videos whose status last changed after `since`, grouped by status."""
    with db() as conn:
        return {r["status"]: r["n"] for r in conn.execute(
            "SELECT status, COUNT(*) AS n FROM videos WHERE updated_at >= ? GROUP BY status",
            (since,)).fetchall()}


def set_manual_cooldown(blocked_until: int) -> None:
    """Admin-set pause of worker fetches. Kept separate from backoff_level so it
    isn't mistaken for (and doesn't escalate) a real YouTube block."""
    with db() as conn:
        conn.execute("UPDATE rate_limit_state SET blocked_until=?, manual=1 WHERE id=1", (blocked_until,))


def clear_manual_cooldown() -> None:
    with db() as conn:
        conn.execute("UPDATE rate_limit_state SET blocked_until=0, manual=0 WHERE id=1")


def set_suspect(video_id: Optional[str]) -> None:
    """Record (or clear, with None) the first failure awaiting confirmation."""
    with db() as conn:
        conn.execute(
            "UPDATE rate_limit_state SET suspect_video_id=?, suspect_at=? WHERE id=1",
            (video_id, _now() if video_id else None),
        )


def start_suspension(*, blocked_until: int, backoff_level: int) -> None:
    """Confirmed block: suspend the main fetch path until `blocked_until`."""
    with db() as conn:
        conn.execute(
            "UPDATE rate_limit_state SET blocked_until=?, backoff_level=?, last_block_at=?, "
            "manual=0, suspect_video_id=NULL, suspect_at=NULL WHERE id=1",
            (blocked_until, backoff_level, _now()),
        )


# ── Gemini daily usage (RPD) ──────────────────────────────────
def reserve_llm_request(day: str, model: str, limit: int) -> bool:
    """Atomically count one request against `model`'s daily limit. Returns False
    (and counts nothing) if the limit is already reached."""
    with db() as conn:
        conn.execute("INSERT OR IGNORE INTO llm_usage (day, model) VALUES (?, ?)", (day, model))
        cur = conn.execute(
            "UPDATE llm_usage SET requests = requests + 1 WHERE day=? AND model=? AND requests < ?",
            (day, model, limit),
        )
        return cur.rowcount == 1


def refund_llm_request(day: str, model: str) -> None:
    with db() as conn:
        conn.execute("UPDATE llm_usage SET requests = MAX(0, requests - 1) WHERE day=? AND model=?", (day, model))


def add_llm_tokens(day: str, model: str, tokens: int) -> None:
    with db() as conn:
        conn.execute("UPDATE llm_usage SET tokens = tokens + ? WHERE day=? AND model=?", (tokens, day, model))


def mark_llm_exhausted(day: str, model: str, limit: int) -> None:
    """Google said this model hit its DAILY quota (maybe from other use of the same
    project): treat it as spent for the rest of the day."""
    with db() as conn:
        conn.execute("INSERT OR IGNORE INTO llm_usage (day, model) VALUES (?, ?)", (day, model))
        conn.execute("UPDATE llm_usage SET requests = MAX(requests, ?) WHERE day=? AND model=?", (limit, day, model))


def llm_usage(day: str) -> dict[str, dict]:
    with db() as conn:
        return {r["model"]: {"requests": r["requests"], "tokens": r["tokens"]} for r in conn.execute(
            "SELECT model, requests, tokens FROM llm_usage WHERE day = ?", (day,)).fetchall()}
