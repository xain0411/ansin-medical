"""
backend/routers/mood.py — 新功能 3：病患長期情緒追蹤與心理感受分析

資料來源：
  - GAD-7 廣泛性焦慮量表（病患自填，0-21 分）
  - 文字留言情緒（AI 客服每輪對話時一併判讀，見 intake.py）
  - 語音情緒（病患同意後，語音輸入轉成文字再由 AI 判讀）
  - 任意視界使用前後的心情自評（1-5）
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend import care_store as store
from backend import database as db

router = APIRouter()

# GAD-7 廣泛性焦慮量表（Spitzer et al., 2006），可免費使用、無需授權。
GAD7_ITEMS = [
    "感覺緊張、焦慮或煩躁",
    "無法停止或控制擔憂",
    "對各種事情過度擔憂",
    "很難放鬆下來",
    "坐立不安，難以靜靜坐著",
    "容易心煩或易怒",
    "感到害怕，好像有可怕的事情會發生",
]
GAD7_OPTIONS = ["完全沒有", "幾天", "一半以上的天數", "幾乎每天"]  # 分數 0-3


def _band(score: int) -> str:
    return ("極輕微" if score <= 4 else "輕度" if score <= 9
            else "中度" if score <= 14 else "重度")


def _patient_by_bed(bed: str) -> dict:
    for u in (db.get_all_users() or {}).values():
        if u.get("role") == "patient" and u.get("bed") == bed:
            return u
    raise HTTPException(404, "找不到該病床的病患")


# ── GAD-7 問卷 ────────────────────────────────────────

@router.get("/api/gad7/questions")
def gad7_questions():
    return {"items": [{"index": i, "text": t, "options": GAD7_OPTIONS} for i, t in enumerate(GAD7_ITEMS)],
            "note": "在過去兩週，您有多常受到以下問題困擾？"}


class Gad7Submit(BaseModel):
    patient_id: str
    answers: list[int]  # 每題 0-3


@router.post("/api/gad7")
def submit_gad7(req: Gad7Submit):
    if len(req.answers) != len(GAD7_ITEMS) or any(a not in (0, 1, 2, 3) for a in req.answers):
        raise HTTPException(400, f"需要 {len(GAD7_ITEMS)} 題、每題 0-3 的作答")
    score = sum(req.answers)
    row = store.add_gad7(req.patient_id, score, req.answers)
    return {"score": score, "band": _band(score), "needs_followup": score >= 10,
            "created_at": row["created_at"]}


# ── 語音情緒分析同意 ──────────────────────────────────

class ConsentReq(BaseModel):
    patient_id: str
    consent: bool


@router.get("/api/mood/consent/{patient_id}")
def get_consent(patient_id: str):
    return {"consent": store.get_voice_consent(patient_id)}


@router.post("/api/mood/consent")
def set_consent(req: ConsentReq):
    store.set_voice_consent(req.patient_id, req.consent)
    return {"consent": req.consent}


# ── 任意視界前後心情 ──────────────────────────────────

class ViewStart(BaseModel):
    patient_id: str
    mood_before: int | None = None  # 1-5，可略過


class ViewEnd(BaseModel):
    mood_after: int | None = None


@router.post("/api/vision/views")
def vision_start(req: ViewStart):
    return {"view_id": store.start_view(req.patient_id, req.mood_before)["id"]}


@router.post("/api/vision/views/{view_id}/end")
def vision_end(view_id: int, req: ViewEnd):
    store.end_view(view_id, req.mood_after)
    return {"success": True}


# ── 時間軸（醫師端與病患端共用）────────────────────────

def _timeline(patient_id: str) -> dict:
    gad7 = store.gad7_list(patient_id)
    moods = store.moods(patient_id)
    views = store.views(patient_id)
    paired = [v for v in views if v["mood_before"] and v["mood_after"]]
    effect = None
    if paired:
        before = sum(v["mood_before"] for v in paired) / len(paired)
        after = sum(v["mood_after"] for v in paired) / len(paired)
        effect = {"sessions": len(paired), "avg_before": round(before, 2),
                  "avg_after": round(after, 2), "avg_change": round(after - before, 2),
                  "improved": sum(1 for v in paired if v["mood_after"] > v["mood_before"])}
    latest = gad7[-1] if gad7 else None
    return {
        "patient_id": patient_id,
        "gad7": [{"at": g["created_at"], "score": g["score"]} for g in gad7],
        "gad7_latest": latest and {"score": latest["score"], "band": _band(latest["score"]),
                                   "needs_followup": latest["score"] >= 10, "at": latest["created_at"]},
        "moods": [{"at": m["created_at"], "score": m["score"], "label": m["label"],
                   "source": m["source"]} for m in moods],
        "vision_views": [{"at": v["started_at"], "before": v["mood_before"], "after": v["mood_after"]}
                         for v in views],
        "vision_effect": effect,
        "voice_consent": store.get_voice_consent(patient_id),
    }


@router.get("/api/mood/{patient_id}/timeline")
def timeline(patient_id: str):
    return _timeline(patient_id)


@router.get("/api/mood/by-bed/{bed}/timeline")
def timeline_by_bed(bed: str):
    p = _patient_by_bed(bed)
    return {**_timeline(p.get("user_id") or p.get("id")), "patient_name": p.get("name")}
