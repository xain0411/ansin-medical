"""
backend/state.py — 執行期共享 in-memory 狀態
醫師的待處理/已完成清單不放在這裡，每次由 doctor_lists() 從 messages 表計算。
這裡只放 transient 資料（ETA、情緒警報、評分）。
"""
from datetime import datetime
from typing import List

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


def ts_key(ts: str | None) -> datetime:
    """把「2026/12/9 08:05」轉成時間，供排序用（文字直接比會把 12/10 排在 12/9 前面）。"""
    try:
        return datetime.strptime(ts or "", "%Y/%m/%d %H:%M")
    except ValueError:
        return datetime.min


def _ts(m: dict) -> datetime:
    return ts_key(m.get("timestamp"))


def doctor_lists(role: str, doctor_id: str | None = None) -> tuple[list, list]:
    """依 messages 表算出某位醫師的待處理／已完成病患（每次從資料庫計算，不留記憶體副本）。

    - 只看分流（route）給這個角色的訊息：主治看 attending、住院看 resident，
      同一位病患可以同時出現在兩位醫師的清單，各自處理自己的部分。
    - 待處理：有分給此角色、尚未回覆、也未按「完成」的訊息
    - 代表訊息：未處理訊息中最緊急（TTAS 等級最小）的一則
    - doctor_id：只列出照護團隊中此角色是這位醫師的病患
    """
    from backend import database as db
    users = {u.get("bed"): u for u in (db.get_all_users() or {}).values() if u.get("role") == "patient"}
    by_bed: dict = {}
    for m in db.get_all_messages():
        if m.get("route") == role:
            by_bed.setdefault(m.get("bed"), []).append(m)

    pending, done = [], []
    for bed, msgs in by_bed.items():
        u = users.get(bed, {})
        team = u.get("care_team") or msgs[-1].get("care_team") or {}
        if doctor_id and (team.get(role) or {}).get("id") != doctor_id:
            continue
        msgs.sort(key=_ts)
        open_msgs = [m for m in msgs if not m.get("replied") and not m.get("doctor_done")]
        rep = (min(open_msgs, key=lambda m: (m.get("ttas_level") or 5, -_ts(m).timestamp()))
               if open_msgs else msgs[-1])
        entry = {
            "bed": bed,
            "patient_name": u.get("name", "病患"),
            "hospital": u.get("hospital", ""),
            "care_team": team,
            "latest_emotion": rep.get("emotion", "") if open_msgs else "✅",
            "latest_message": rep.get("text", ""),
            "latest_ttas_level": rep.get("ttas_level") or 0,
            "latest_route": role,
            "timestamp": rep.get("timestamp", ""),
            "unread": len(open_msgs),
        }
        (pending if open_msgs else done).append(entry)
    done.sort(key=lambda e: _ts(e), reverse=True)
    return pending, done
