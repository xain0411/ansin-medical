"""
backend/care_store.py — demo 新功能資料表的存取（intake / 摘要 / 情緒追蹤）
資料表定義在 database.py 的 _DDL。
"""
from __future__ import annotations

from datetime import datetime

from psycopg2.extras import Json, RealDictCursor

from backend.database import get_conn


def _rows(sql: str, params: tuple = ()) -> list[dict]:
    with get_conn() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(sql, params)
        return [dict(r) for r in cur.fetchall()]


def _one(sql: str, params: tuple = ()) -> dict | None:
    rows = _rows(sql, params)
    return rows[0] if rows else None


# ── 1. AI 客服多輪追問 ──────────────────────────────────

def create_intake(patient_id: str, bed: str) -> dict:
    return _one(
        "INSERT INTO intake_sessions (patient_id, bed) VALUES (%s,%s) RETURNING *",
        (patient_id, bed),
    )


def get_intake(session_id: int) -> dict | None:
    return _one("SELECT * FROM intake_sessions WHERE id=%s", (session_id,))


def update_intake(session_id: int, **fields) -> None:
    if not fields:
        return
    cols, vals = [], []
    for k, v in fields.items():
        cols.append(f"{k}=%s")
        vals.append(Json(v) if isinstance(v, (dict, list)) else v)
    vals.append(session_id)
    with get_conn() as conn:
        conn.cursor().execute(
            f"UPDATE intake_sessions SET {', '.join(cols)}, updated_at=now() WHERE id=%s",
            tuple(vals),
        )


def intakes_since(patient_id: str, since: datetime) -> list[dict]:
    return _rows(
        "SELECT * FROM intake_sessions WHERE patient_id=%s AND created_at>=%s ORDER BY created_at",
        (patient_id, since),
    )


# ── 2. 24 小時需求摘要 ──────────────────────────────────

def add_summary(doctor_id: str, patient_id: str, bed: str, patient_name: str,
                content: dict, period_start: datetime, period_end: datetime,
                trigger: str) -> dict:
    return _one(
        """INSERT INTO daily_summaries
           (doctor_id, patient_id, bed, patient_name, content, period_start, period_end, trigger)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
        (doctor_id, patient_id, bed, patient_name, Json(content),
         period_start, period_end, trigger),
    )


def latest_summaries(doctor_id: str, limit: int = 30) -> list[dict]:
    return _rows(
        "SELECT * FROM daily_summaries WHERE doctor_id=%s ORDER BY created_at DESC LIMIT %s",
        (doctor_id, limit),
    )


def mark_summaries_read(doctor_id: str) -> None:
    with get_conn() as conn:
        conn.cursor().execute(
            "UPDATE daily_summaries SET read=TRUE WHERE doctor_id=%s", (doctor_id,)
        )


# ── 3. 長期情緒追蹤 ─────────────────────────────────────

def add_mood(patient_id: str, source: str, score: int, label: str, note: str = "") -> None:
    with get_conn() as conn:
        conn.cursor().execute(
            "INSERT INTO mood_logs (patient_id, source, score, label, note) VALUES (%s,%s,%s,%s,%s)",
            (patient_id, source, score, label, note),
        )


def moods(patient_id: str, since: datetime | None = None) -> list[dict]:
    if since:
        return _rows("SELECT * FROM mood_logs WHERE patient_id=%s AND created_at>=%s ORDER BY created_at",
                     (patient_id, since))
    return _rows("SELECT * FROM mood_logs WHERE patient_id=%s ORDER BY created_at", (patient_id,))


def add_hads(patient_id: str, anxiety: int, depression: int, answers: list) -> dict:
    return _one(
        """INSERT INTO hads_responses (patient_id, anxiety, depression, answers)
           VALUES (%s,%s,%s,%s) RETURNING *""",
        (patient_id, anxiety, depression, Json(answers)),
    )


def hads_list(patient_id: str) -> list[dict]:
    return _rows("SELECT * FROM hads_responses WHERE patient_id=%s ORDER BY created_at", (patient_id,))


def start_view(patient_id: str, mood_before: int | None) -> dict:
    return _one(
        "INSERT INTO vision_views (patient_id, mood_before) VALUES (%s,%s) RETURNING *",
        (patient_id, mood_before),
    )


def end_view(view_id: int, mood_after: int | None) -> None:
    with get_conn() as conn:
        conn.cursor().execute(
            "UPDATE vision_views SET mood_after=%s, ended_at=now() WHERE id=%s",
            (mood_after, view_id),
        )


def views(patient_id: str) -> list[dict]:
    return _rows("SELECT * FROM vision_views WHERE patient_id=%s ORDER BY started_at", (patient_id,))


def get_voice_consent(patient_id: str) -> bool:
    row = _one("SELECT voice_emotion_consent FROM patient_settings WHERE patient_id=%s", (patient_id,))
    return bool(row and row["voice_emotion_consent"])


def set_voice_consent(patient_id: str, consent: bool) -> None:
    with get_conn() as conn:
        conn.cursor().execute(
            """INSERT INTO patient_settings (patient_id, voice_emotion_consent, consent_at)
               VALUES (%s,%s,now())
               ON CONFLICT (patient_id) DO UPDATE
               SET voice_emotion_consent=EXCLUDED.voice_emotion_consent, consent_at=now()""",
            (patient_id, consent),
        )
