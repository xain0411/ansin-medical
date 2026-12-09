# uv run uvicorn backend.main:app --reload --port 18001
# uv run uvicorn backend.main:app --reload --port 18001 --host 0.0.0.0

"""backend/main.py — FastAPI 進入點（精簡版）"""
import asyncio
import os
import threading

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from dotenv import load_dotenv

load_dotenv()

from backend import database, state
from backend.ws_manager import ws_mgr
from backend.ml import clip, clap
from backend.routers import auth, messages, crowd, camera, video
from backend.routers import intake, summary, mood

app = FastAPI(title="以病患為中心的智慧住院助理系統 API", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── 啟動事件 ────────────────────────────────────────────
@app.on_event("startup")
def _startup():
    database.init_db()
    state.seed_from_fake_db()
    # 背景預熱 CLIP / CLAP 模型，避免第一次請求等待過久
    # 兩個模型在同一條背景執行緒依序載入：平行載入會同時 import huggingface_hub，
    # 偶發循環匯入錯誤導致兩個模型都載入失敗
    def _warm_models():
        clip._load_clip_models()
        clap._load_clap_model()
    threading.Thread(target=_warm_models, daemon=True).start()


@app.on_event("startup")
async def _start_summary_scheduler():
    # 新功能 2：每天固定時間產生 24 小時需求摘要
    asyncio.create_task(summary.scheduler_loop())

# ── WebSocket ──────────────────────────────────────────
@app.websocket("/ws/{user_id}")
async def websocket_endpoint(
    websocket: WebSocket,
    user_id: str,
    role: str = "",
    doctor_type: str = "",
):
    await ws_mgr.connect(user_id, websocket, role=role, doctor_type=doctor_type)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_mgr.disconnect(user_id, websocket)

# ── 靜態檔案 ────────────────────────────────────────────
_BASE = os.path.dirname(__file__)
FRONTEND_DIR = os.path.join(_BASE, "..", "frontend")
UPLOAD_DIR   = os.path.join(_BASE, "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

app.mount("/static",  StaticFiles(directory=FRONTEND_DIR), name="static")
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR),   name="uploads")

@app.get("/", response_class=FileResponse)
def serve_index():
    return os.path.join(FRONTEND_DIR, "index.html")


@app.middleware("http")
async def _no_stale_frontend(request, call_next):
    """網頁與前端檔案每次都向伺服器確認是否更新（沒變時只回 304，不重新下載），
    避免更新程式後瀏覽器仍沿用快取的舊版。"""
    resp = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp

# ── Routers ─────────────────────────────────────────────
app.include_router(auth.router)
app.include_router(messages.router)
app.include_router(crowd.router)
app.include_router(camera.router)
app.include_router(video.router)
app.include_router(intake.router)
app.include_router(summary.router)
app.include_router(mood.router)


@app.get("/api/config/maps-key")
def maps_key():
    """瀏覽器載入 Google 地圖用的金鑰（本來就會出現在前端，請在 Google Cloud 限制可用網址）。"""
    return {"key": os.getenv("GOOGLE_MAPS_API_KEY", "")}
