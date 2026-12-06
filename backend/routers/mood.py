"""
backend/routers/mood.py — 新功能 3：病患長期情緒追蹤與心理感受分析

資料來源：
  - HADS 醫院焦慮憂鬱量表（病患自填，焦慮/憂鬱各 0-21 分）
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

# HADS 14 題（A=焦慮、D=憂鬱），選項依原量表順序列出，第二個值為該選項分數。
# 註：正式臨床使用 HADS 需取得版權授權並採用經驗證的中文版本；此為 demo 用的改寫文字。
HADS_ITEMS = [
    ("A", "我感到緊張或「繃得很緊」", [("大部分時間", 3), ("很多時候", 2), ("偶爾", 1), ("完全沒有", 0)]),
    ("D", "我對以前喜歡的事情，仍然感到喜歡", [("和以前一樣", 0), ("不如以前", 1), ("只有一點點", 2), ("幾乎沒有", 3)]),
    ("A", "我有一種害怕的感覺，好像有什麼可怕的事要發生", [("非常肯定，而且很嚴重", 3), ("有，但不太嚴重", 2), ("有一點，但不困擾我", 1), ("完全沒有", 0)]),
    ("D", "我能笑出來，也能看到事情有趣的一面", [("和以前一樣", 0), ("現在少了一些", 1), ("現在確實少很多", 2), ("完全不能", 3)]),
    ("A", "我腦中充滿令人擔心的想法", [("大部分時間", 3), ("很多時候", 2), ("有時候，但不常", 1), ("只是偶爾", 0)]),
    ("D", "我感到開心", [("完全沒有", 3), ("不常", 2), ("有時候", 1), ("大部分時間", 0)]),
    ("A", "我能安心坐著，感到放鬆", [("一定可以", 0), ("通常可以", 1), ("不常", 2), ("完全不能", 3)]),
    ("D", "我覺得自己做事、思考都變慢了", [("幾乎一直如此", 3), ("很常", 2), ("有時候", 1), ("完全沒有", 0)]),
    ("A", "我有一種胃裡不舒服、心裡發慌的害怕感", [("完全沒有", 0), ("偶爾", 1), ("相當常", 2), ("非常常", 3)]),
    ("D", "我對自己的外表失去興趣", [("確實如此", 3), ("沒有像應該的那樣在意", 2), ("可能沒那麼在意", 1), ("和以前一樣在意", 0)]),
    ("A", "我感到坐立不安，好像一定要動來動去", [("非常嚴重", 3), ("相當多", 2), ("不太多", 1), ("完全沒有", 0)]),
    ("D", "我會期待並享受即將發生的事情", [("和以前一樣", 0), ("比以前少一些", 1), ("確實比以前少", 2), ("幾乎沒有", 3)]),
    ("A", "我會突然感到恐慌", [("非常頻繁", 3), ("相當常", 2), ("不太常", 1), ("完全沒有", 0)]),
    ("D", "我能享受一本好書、廣播或電視節目", [("常常", 0), ("有時候", 1), ("不常", 2), ("很少", 3)]),
]


def _band(score: int) -> str:
    return "正常" if score <= 7 else "臨界" if score <= 10 else "異常"


def _patient_by_bed(bed: str) -> dict:
    for u in (db.get_all_users() or {}).values():
        if u.get("role") == "patient" and u.get("bed") == bed:
            return u
    raise HTTPException(404, "找不到該病床的病患")


# ── HADS 問卷 ─────────────────────────────────────────

@router.get("/api/hads/questions")
def hads_questions():
    return {"items": [{"index": i, "scale": s, "text": t, "options": [o for o, _ in opts]}
                      for i, (s, t, opts) in enumerate(HADS_ITEMS)],
            "note": "請依「過去一週」的感受作答"}


class HadsSubmit(BaseModel):
    patient_id: str
    answers: list[int]  # 每題選擇的選項索引（0-3）


@router.post("/api/hads")
def submit_hads(req: HadsSubmit):
    if len(req.answers) != len(HADS_ITEMS) or any(a not in (0, 1, 2, 3) for a in req.answers):
        raise HTTPException(400, f"需要 {len(HADS_ITEMS)} 題、每題 0-3 的作答")
    a = d = 0
    for (scale, _, opts), choice in zip(HADS_ITEMS, req.answers):
        score = opts[choice][1]
        if scale == "A":
            a += score
        else:
            d += score
    row = store.add_hads(req.patient_id, a, d, req.answers)
    return {"anxiety": a, "depression": d, "anxiety_band": _band(a),
            "depression_band": _band(d), "created_at": row["created_at"]}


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
    hads = store.hads_list(patient_id)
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
    latest = hads[-1] if hads else None
    return {
        "patient_id": patient_id,
        "hads": [{"at": h["created_at"], "anxiety": h["anxiety"], "depression": h["depression"]} for h in hads],
        "hads_latest": latest and {"anxiety": latest["anxiety"], "depression": latest["depression"],
                                   "anxiety_band": _band(latest["anxiety"]),
                                   "depression_band": _band(latest["depression"]),
                                   "at": latest["created_at"]},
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
