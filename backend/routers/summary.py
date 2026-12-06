"""
backend/routers/summary.py — 新功能 2：AI 病患 24 小時需求摘要

每天 SUMMARY_HOUR 點（預設 07:00，查房前）自動為每位住院病患整理過去 24 小時的
需求、症狀回報、主要疑問與尚未處理事項，傳給該病患照護團隊中的主治與住院醫師。
醫師端也可以按「立即產生」手動觸發（demo 用）。
"""
from __future__ import annotations

import asyncio
import os
from datetime import datetime, timedelta

from fastapi import APIRouter

from backend import care_store as store
from backend import database as db
from backend.llm import LLMUnavailable, call_json
from backend.ws_manager import ws_mgr

router = APIRouter()

SUMMARY_HOUR = int(os.getenv("SUMMARY_HOUR", "7"))

SUMMARY_SYSTEM_PROMPT = """你是住院病房的臨床助理，要在醫師查房前，把一位病患過去 24 小時透過系統提出的內容整理成條列摘要。
規則：
- 只根據提供的資料，不推測、不診斷、不給治療建議。
- 每一條都要短（30 字內），用繁體中文，醫師 10 秒內能讀完。
- 「尚未處理事項」只列醫護人員還沒回覆或還沒完成的需求。
- 某一類沒有內容就回傳空陣列。
- headline 用一句話說明這位病患今天最需要醫師注意的事（沒有特別狀況就寫「狀況平穩」）。"""

_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["headline", "needs", "symptoms", "questions", "pending", "mood"],
    "properties": {
        "headline": {"type": "string"},
        "needs": {"type": "array", "items": {"type": "string"}},
        "symptoms": {"type": "array", "items": {"type": "string"}},
        "questions": {"type": "array", "items": {"type": "string"}},
        "pending": {"type": "array", "items": {"type": "string"}},
        "mood": {"type": "string"},
    },
}

_LEVEL = {1: "L1復甦急救", 2: "L2危急", 3: "L3緊急", 4: "L4次緊急", 5: "L5非緊急"}


def _parse_ts(ts: str) -> datetime | None:
    try:
        return datetime.strptime(ts, "%Y/%m/%d %H:%M")
    except (TypeError, ValueError):
        return None


def _collect(patient: dict, start: datetime, end: datetime) -> str:
    """把病患 24 小時內的訊息、情緒、問卷整理成給 LLM 的文字。"""
    lines = []
    for m in db.get_messages_by_patient(patient["user_id"]):
        t = _parse_ts(m.get("timestamp"))
        if not t or not (start <= t <= end):
            continue
        status = f"已回覆：{m['reply_text']}" if m.get("replied") else "尚未回覆"
        lines.append(f"- [{m['timestamp']}][{_LEVEL.get(m.get('ttas_level'), '')}]"
                     f"[心情:{m.get('emotion', '')}] {m.get('text', '')}（{status}）")
    since = start.astimezone()  # DB 欄位為 TIMESTAMPTZ，用帶時區的時間比較
    moods = store.moods(patient["user_id"], since=since)
    hads = [h for h in store.hads_list(patient["user_id"]) if h["created_at"] >= since]
    if not lines and not moods and not hads:
        return ""
    out = ["【病患留言】", *(lines or ["（無）"])]
    if moods:
        out.append("【情緒紀錄（0-100，越高越好）】")
        out += [f"- {x['created_at'].astimezone():%m/%d %H:%M} {x['score']} {x['label']}" for x in moods]
    if hads:
        out.append("【HADS 問卷】")
        out += [f"- {h['created_at'].astimezone():%m/%d %H:%M} 焦慮 {h['anxiety']}/21、憂鬱 {h['depression']}/21" for h in hads]
    return "\n".join(out)


def _summarize(patient: dict, start: datetime, end: datetime) -> dict | None:
    data = _collect(patient, start, end)
    if not data:
        return None
    return call_json(
        SUMMARY_SYSTEM_PROMPT,
        [{"role": "user", "content": f"病患：{patient.get('name')}（{patient.get('bed')} 床）\n"
                                     f"期間：{start:%m/%d %H:%M} – {end:%m/%d %H:%M}\n\n{data}"}],
        _SCHEMA, effort="medium",
    )


async def generate(trigger: str, only_doctor: str | None = None) -> dict:
    """為所有病患產生摘要，寫入每位收件醫師；回傳統計。"""
    end = datetime.now()
    start = end - timedelta(hours=24)
    created, skipped, errors = 0, 0, []
    for p in (db.get_all_users() or {}).values():
        if p.get("role") != "patient":
            continue
        p.setdefault("user_id", p.get("id"))
        team = p.get("care_team") or {}
        doctors = [d["id"] for d in (team.get("attending"), team.get("resident")) if d and d.get("id")]
        if only_doctor:
            doctors = [d for d in doctors if d == only_doctor]
        if not doctors:
            continue
        try:
            content = await asyncio.to_thread(_summarize, p, start, end)
        except LLMUnavailable as e:
            errors.append(f"{p.get('name')}：{e}")
            continue
        if content is None:
            skipped += 1
            continue
        for doc in doctors:
            store.add_summary(doc, p["user_id"], p.get("bed", ""), p.get("name", ""),
                              content, start.astimezone(), end.astimezone(), trigger)
            await ws_mgr.push(doc, {"event": "daily_summary", "patient_name": p.get("name"),
                                    "headline": content["headline"]})
        created += 1
    return {"created": created, "skipped_no_activity": skipped, "errors": errors}


async def scheduler_loop():
    """背景排程：每天 SUMMARY_HOUR:00 產生一次。"""
    while True:
        now = datetime.now()
        nxt = now.replace(hour=SUMMARY_HOUR, minute=0, second=0, microsecond=0)
        if nxt <= now:
            nxt += timedelta(days=1)
        await asyncio.sleep((nxt - now).total_seconds())
        try:
            r = await generate("scheduled")
            print(f"[摘要] {datetime.now():%m/%d %H:%M} 排程完成：{r}")
        except Exception as e:  # 排程不能因單次失敗而停止
            print(f"[摘要] 排程失敗：{e}")


@router.get("/api/summaries/{doctor_id}")
def list_summaries(doctor_id: str):
    rows = store.latest_summaries(doctor_id)
    return {"summaries": rows, "unread": sum(1 for r in rows if not r["read"]),
            "schedule": f"每天 {SUMMARY_HOUR:02d}:00 自動產生"}


@router.post("/api/summaries/{doctor_id}/read")
def read_summaries(doctor_id: str):
    store.mark_summaries_read(doctor_id)
    return {"success": True}


@router.post("/api/summaries/generate")
async def generate_now(doctor_id: str | None = None):
    return await generate("manual", only_doctor=doctor_id)
