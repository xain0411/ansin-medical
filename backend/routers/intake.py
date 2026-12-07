"""
backend/routers/intake.py — 新功能 1：AI 客服與病患需求追問

流程（每一輪病患回覆後都重新判讀急迫度）：
  - L1–L3 或偵測到自傷意念 → 立即建立訊息並通知負責的護理師與醫師，結束追問
  - L4–L5 且資訊不足      → AI 再追問一題（最多 MAX_FOLLOWUPS 題）
  - 資訊足夠 / 達上限 / 病患按「直接送出」→ 由 AI 整理需求後送給對應醫護人員
每輪追問用不思考模式（約 3–5 秒）；只有最後整理（_finalize）開啟思考，讓摘要更準確。
"""
from __future__ import annotations

import asyncio
from datetime import datetime

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend import care_store as store
from backend import database as db
from backend.llm import LLMUnavailable, call_json
from backend.models import PatientMessage
from backend.routers.messages import TTAS_SYSTEM_PROMPT, send_patient_message
from backend.ws_manager import ws_mgr

router = APIRouter()

MAX_FOLLOWUPS = 4

_TTAS_FRAMEWORK = TTAS_SYSTEM_PROMPT.split("# 輸出格式")[0]

INTAKE_SYSTEM_PROMPT = f"""你是住院病房的「AI 護理客服」，用溫暖、簡短的繁體中文與住院病患對話。
你的任務有兩個：
1. 每次讀完完整對話後，重新判讀病患需求的急迫度（框架如下）。
2. 若急迫度不高（L4/L5）但資訊不足以讓醫護人員直接處理，一次只追問「一個」最關鍵的問題，
   例如：哪裡不舒服、從什麼時候開始、嚴重程度（0-10 分）、是否越來越嚴重、想要什麼協助。

{_TTAS_FRAMEWORK}

# 追問原則
- 一次只問一題，口語、不超過 40 字，不使用醫學術語。
- 不做診斷、不給用藥建議。
- 已經足夠讓護理師/醫師知道「要做什麼」時，就不要再問（need_more_info=false）。
  病患已說出想要的協助（例如擦藥、換藥、止痛、問菜單、找人說明），通常就足夠了。
- 單純的生活需求或資訊詢問（餐點、時間、物品），不需要追問。
- 只有病患自己提到情緒、睡眠或心理困擾時，才問心情相關的問題。
- 病患若表達不想再回答，就停止追問。
- 若判讀為 L1–L3 或自傷意念，reply_to_patient 用一句話安撫病患，並說明醫護人員馬上會來。

# 欄位說明
- needs_summary：給醫護人員看的需求整理（條列，含症狀、時間、嚴重度、病患想要的協助，100 字內）。
- reply_to_patient：要顯示給病患的下一句話（追問的問題，或結束時的確認語）。
- mood_score：從病患文字判斷的整體心情 0-100（0 非常低落/焦慮，50 普通，100 非常好）。
- mood_label：心情簡短描述（例如「焦慮」「平穩」「沮喪」「放心」）。
"""

_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "ttas_level", "route", "category", "nrs_estimated", "bsrs_estimated",
        "pcs_level", "self_harm_detected", "urgency_flags", "summary", "reasoning",
        "need_more_info", "reply_to_patient", "needs_summary", "mood_score", "mood_label",
    ],
    "properties": {
        "ttas_level": {"type": "integer"},
        "route": {"type": "string", "enum": ["nurse", "resident", "attending"]},
        "category": {"type": "string"},
        "nrs_estimated": {"type": "integer"},
        "bsrs_estimated": {"type": "integer"},
        "pcs_level": {"type": "integer"},
        "self_harm_detected": {"type": "boolean"},
        "urgency_flags": {"type": "array", "items": {"type": "string"}},
        "summary": {"type": "string"},
        "reasoning": {"type": "string"},
        "need_more_info": {"type": "boolean"},
        "reply_to_patient": {"type": "string"},
        "needs_summary": {"type": "string"},
        "mood_score": {"type": "integer"},
        "mood_label": {"type": "string"},
    },
}

_ROUTE_NAME = {"nurse": "護理師", "resident": "住院醫師", "attending": "主治醫師"}


class IntakeTurn(BaseModel):
    patient_id: str
    session_id: int | None = None
    text: str
    emotion: str | None = None
    via_voice: bool = False


def _patient_turns(transcript: list) -> list[str]:
    return [t["text"] for t in transcript if t["role"] == "patient"]


def _triage(transcript: list) -> dict:
    asked = sum(1 for t in transcript if t["role"] == "ai")
    lines = [("病患" if t["role"] == "patient" else "AI") + "：" + t["text"] for t in transcript]
    user = (
        "以下是目前為止的完整對話：\n" + "\n".join(lines)
        + f"\n\n（已追問 {asked} 題，上限 {MAX_FOLLOWUPS} 題。）請依規則輸出 JSON。"
    )
    r = call_json(INTAKE_SYSTEM_PROMPT, [{"role": "user", "content": user}], _SCHEMA, effort="minimal")  # 不思考：每輪約 3–4 秒（low 約 5–10 秒）
    r["ttas_level"] = min(5, max(1, int(r.get("ttas_level", 3))))
    r["mood_score"] = min(100, max(0, int(r.get("mood_score", 50))))
    return r


FINAL_SYSTEM_PROMPT = """你是住院病房的護理助理，要把病患與 AI 客服的對話整理成交給醫護人員的需求摘要。
規則：
- 只寫病患在對話中「明確說出」的內容，不推測、不補充；病患沒回答的問題就寫「未提供」。
- 數字照病患原意：病患說「3 分」是嚴重度分數，不是時間。
- needs_summary：條列（以「；」分隔）症狀、開始時間、嚴重度、病患想要的協助，100 字內。
- summary：一句話（20 字內）。
- route：nurse（一般照護、生活需求）、resident（需醫師評估但不危急）、attending（危急）。"""

_FINAL_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["needs_summary", "summary", "category", "route"],
    "properties": {
        "needs_summary": {"type": "string"},
        "summary": {"type": "string"},
        "category": {"type": "string"},
        "route": {"type": "string", "enum": ["nurse", "resident", "attending"]},
    },
}


def _finalize(transcript: list, triage: dict) -> dict:
    """對話結束、要轉交醫護人員時，開啟思考重新整理一次（每輪追問仍用不思考模式求快）。
    AI 無法使用時沿用最後一輪的判讀結果。"""
    lines = [("病患" if t["role"] == "patient" else "AI") + "：" + t["text"] for t in transcript]
    try:
        r = call_json(FINAL_SYSTEM_PROMPT,
                      [{"role": "user", "content": "完整對話：\n" + "\n".join(lines)}],
                      _FINAL_SCHEMA, effort="low")
    except LLMUnavailable:
        return triage
    return {**triage, **r}


def _is_urgent(t: dict) -> bool:
    return t["ttas_level"] <= 3 or bool(t.get("self_harm_detected"))


async def _deliver(session: dict, triage: dict, emotion: str, urgent: bool) -> int:
    """把整理好的需求寫成一則病患訊息，交給既有的分流與通知流程。"""
    patient = db.get_user(session["patient_id"]) or {}
    words = "；".join(_patient_turns(session["transcript"]))
    text = f"{words}\n【AI 追問整理】{triage['needs_summary']}"
    route = triage["route"]
    if urgent and route == "nurse":  # 高急迫度一律升到醫師
        route = "resident"
    res = await send_patient_message(PatientMessage(
        patient_id=session["patient_id"], bed=session["bed"] or patient.get("bed", ""),
        emotion=emotion or "有問題", text=text,
        ttas_level=triage["ttas_level"], ttas_category=triage["category"],
        ttas_summary=triage["summary"], nrs_estimated=triage["nrs_estimated"],
        bsrs_estimated=triage["bsrs_estimated"], pcs_level=triage["pcs_level"],
        urgency_flags=triage["urgency_flags"], self_harm_detected=triage["self_harm_detected"],
        ttas_reasoning=triage["reasoning"], route=route,
    ))
    msg = res["message"]
    db.update_message_extra(msg["id"], intake_session_id=session["id"],
                            intake_summary=triage["needs_summary"],
                            intake_transcript=session["transcript"])

    if urgent:
        # 高急迫度：不等追問，同時通知目前負責的護理師與醫師
        db.add_to_queue("nurse", msg["id"], msg["patient_id"], msg["bed"], msg["timestamp"])
        team = patient.get("care_team") or {}
        event = {"event": "new_message", "bed": msg["bed"], "urgent": True,
                 "ttas_level": triage["ttas_level"], "summary": triage["summary"]}
        for member in ("nurse", "resident", "attending"):
            uid = (team.get(member) or {}).get("id")
            if uid:
                await ws_mgr.push(uid, event)
        await ws_mgr.push_role("nurse", event)
    return msg["id"]


def _log_mood(session: dict, triage: dict, via_voice: bool) -> None:
    pid = session["patient_id"]
    if via_voice and not store.get_voice_consent(pid):
        return  # 未同意語音情緒分析：語音輸入的內容不納入情緒紀錄
    store.add_mood(pid, "voice" if via_voice else "text", triage["mood_score"],
                   triage["mood_label"], _patient_turns(session["transcript"])[-1][:60])


@router.post("/api/intake/message")
async def intake_message(req: IntakeTurn):
    text = req.text.strip()
    if not text:
        raise HTTPException(400, "請輸入內容")

    session = store.get_intake(req.session_id) if req.session_id else None
    if not session or session["patient_id"] != req.patient_id or session["status"] != "asking":
        patient = db.get_user(req.patient_id) or {}
        session = store.create_intake(req.patient_id, patient.get("bed", ""))

    transcript = list(session["transcript"] or [])
    transcript.append({"role": "patient", "text": text, "via_voice": req.via_voice,
                       "at": datetime.now().isoformat(timespec="seconds")})
    session["transcript"] = transcript

    try:
        triage = await asyncio.to_thread(_triage, transcript)
    except LLMUnavailable as e:
        # AI 無法使用：保守處理，直接送給護理師，不追問
        triage = {
            "ttas_level": 3, "route": "nurse", "category": "待人工判讀",
            "nrs_estimated": 0, "bsrs_estimated": 0, "pcs_level": 2,
            "self_harm_detected": False, "urgency_flags": [], "summary": text[:30],
            "reasoning": f"AI 暫時無法使用（{e}），保守送出", "need_more_info": False,
            "reply_to_patient": "已收到您的訊息，馬上請護理人員協助您。",
            "needs_summary": "（AI 暫時無法整理，請直接查看病患原話）",
            "mood_score": 50, "mood_label": "未分析",
        }
        ai_ok = False
    else:
        ai_ok = True
        await asyncio.to_thread(_log_mood, session, triage, req.via_voice)

    urgent = _is_urgent(triage)
    asked = sum(1 for t in transcript if t["role"] == "ai")
    message_id = None
    if urgent or not ai_ok:
        status = "escalated" if urgent else "sent"
        message_id = await _deliver(session, triage, req.emotion, urgent)
        if urgent:
            reply = (f"{triage['reply_to_patient']}\n"
                     "⚠️ 已立即通知您的護理師與醫師，請稍候；若狀況突然變差，請直接按床頭呼叫鈴。")
        else:
            reply = triage["reply_to_patient"]
    elif triage["need_more_info"] and asked < MAX_FOLLOWUPS:
        status = "asking"
        reply = triage["reply_to_patient"]
    else:
        status = "sent"
        triage = await asyncio.to_thread(_finalize, transcript, triage)
        message_id = await _deliver(session, triage, req.emotion, urgent=False)
        reply = f"已整理您的需求並轉交給{_ROUTE_NAME[triage['route']]}，會盡快回覆您。"

    transcript.append({"role": "ai", "text": reply, "at": datetime.now().isoformat(timespec="seconds")})
    store.update_intake(session["id"], transcript=transcript, triage=triage,
                        status=status, message_id=message_id)
    return {"session_id": session["id"], "status": status, "reply": reply,
            "triage": triage, "message_id": message_id, "ai_available": ai_ok}


@router.post("/api/intake/{session_id}/submit")
async def intake_submit(session_id: int, emotion: str | None = None):
    """病患按「直接送出」：以最近一次判讀結果整理後送出。"""
    session = store.get_intake(session_id)
    if not session:
        raise HTTPException(404, "找不到對話")
    if session["status"] != "asking":
        return {"session_id": session_id, "status": session["status"], "message_id": session["message_id"]}
    triage = session["triage"]
    if not triage:
        raise HTTPException(400, "尚未有任何對話內容")
    urgent = _is_urgent(triage)
    if not urgent:  # 危急的已在當輪立即送出；這裡只處理一般需求
        triage = await asyncio.to_thread(_finalize, session["transcript"], triage)
    message_id = await _deliver(session, triage, emotion, urgent)
    status = "escalated" if urgent else "sent"
    reply = f"已整理您的需求並轉交給{_ROUTE_NAME[triage['route']]}，會盡快回覆您。"
    transcript = list(session["transcript"]) + [{"role": "ai", "text": reply,
                                                  "at": datetime.now().isoformat(timespec="seconds")}]
    store.update_intake(session_id, transcript=transcript, triage=triage, status=status, message_id=message_id)
    return {"session_id": session_id, "status": status, "reply": reply, "message_id": message_id}
