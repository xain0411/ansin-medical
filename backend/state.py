"""
backend/state.py — 執行期共享 in-memory 狀態
醫師的待處理/已完成清單在啟動時從 messages 表重建（rebuild_patient_lists），
其餘為純 transient（ETA、情緒警報、評分）。
"""
from datetime import datetime
from typing import List

# ── 待回覆 / 已完成病患（從 messages 表重建）──────────
PENDING_PATIENTS: List[dict] = []
DONE_PATIENTS: List[dict] = []

# ── 醫師預計回覆時間通知（transient）──────────────────
ETA_NOTICES: List[dict] = []

# ── 微表情情緒警報（transient）────────────────────────
EMOTION_ALERTS: List[dict] = []

# ── 病患評分紀錄（transient）──────────────────────────
RATINGS: List[dict] = []

# ── 已刪除通知 ID（transient）─────────────────────────
DELETED_NOTIF_IDS: set = set()

# ── 好友申請詳細資料 cache（pending, 含 from_name/message）
FRIEND_REQUEST_CACHE: List[dict] = []

# ── 排行榜獎勵紀錄（seed from fake_db）────────────────
LEADERBOARD_REWARDS: dict = {}


def seed_from_fake_db():
    """啟動時從 fake_db 讀取種子狀態（只影響 in-memory transient 資料）。"""
    import sys, os
    sys.path.insert(0, os.path.dirname(__file__))
    try:
        import fake_db as fdb
        LEADERBOARD_REWARDS.update(fdb.LEADERBOARD_REWARDS)
        FRIEND_REQUEST_CACHE.extend(fdb.FRIEND_REQUESTS)
        RATINGS.extend(getattr(fdb, "RATINGS", []))
    except Exception as e:
        print(f"[STATE] seed_from_fake_db 失敗：{e}")


_DOCTOR_ROUTES = ("resident", "attending")


def _ts(m: dict) -> datetime:
    try:
        return datetime.strptime(m.get("timestamp") or "", "%Y/%m/%d %H:%M")
    except ValueError:
        return datetime.min


def rebuild_patient_lists() -> None:
    """依 messages 表重建醫師端的待處理/已完成清單，讓容器重啟後不會漏掉未回覆的訊息。

    - 待處理：該床有尚未回覆、也未被醫師標記完成的訊息
    - 代表訊息：取未處理訊息中最緊急（TTAS 等級最小）的一則，避免較新的輕微訊息蓋過危急訊息
    """
    from backend import database as db
    users = {u.get("bed"): u for u in (db.get_all_users() or {}).values() if u.get("role") == "patient"}
    by_bed: dict = {}
    for m in db.get_all_messages():
        by_bed.setdefault(m.get("bed"), []).append(m)

    pending, done = [], []
    for bed, msgs in by_bed.items():
        msgs.sort(key=_ts)
        latest = msgs[-1]
        open_msgs = [m for m in msgs if not m.get("replied") and not m.get("doctor_done")]
        rep = min(open_msgs, key=lambda m: (m.get("ttas_level") or 5, -_ts(m).timestamp())) if open_msgs else latest
        u = users.get(bed, {})
        entry = {
            "bed": bed,
            "patient_name": u.get("name", "病患"),
            "hospital": u.get("hospital", ""),
            "care_team": u.get("care_team") or rep.get("care_team") or {},
            "latest_emotion": rep.get("emotion", "") if open_msgs else "✅",
            "latest_message": rep.get("text", ""),
            "latest_ttas_level": rep.get("ttas_level") or 0,
            "latest_route": rep.get("route", ""),
            "timestamp": rep.get("timestamp", ""),
            "unread": len(open_msgs),
        }
        (pending if open_msgs else done).append(entry)

    PENDING_PATIENTS[:] = pending
    DONE_PATIENTS[:] = done
    print(f"[STATE] 待處理 {len(pending)} 床、已完成 {len(done)} 床（從資料庫重建）")

