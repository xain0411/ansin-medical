"""backend/routers/auth.py — 登入"""
from fastapi import APIRouter, HTTPException
from backend.models import LoginRequest
from backend import database as db

router = APIRouter()


@router.post("/api/login")
def login(req: LoginRequest):
    """登入（Demo：任何密碼都接受）"""
    try:
        user = db.get_user(req.user_id)
    except Exception:
        # DB 不可用時 fallback 到 fake_db
        import fake_db as fdb
        user = fdb.USERS.get(req.user_id)
    if not user:
        raise HTTPException(status_code=401, detail="帳號不存在")
    return {"success": True, "user": user}




