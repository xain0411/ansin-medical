# 以病患為中心的智慧住院助理系統 — 後端（FastAPI，同時提供前端頁面）
FROM python:3.12-slim

# opencv 需要的系統函式庫；tzdata 讓容器使用台灣時間（訊息時間戳、07:00 摘要排程）
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 tzdata \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models \
    TZ=Asia/Taipei

# 先只裝套件（程式碼改動時不必重裝，build 比較快）
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project --no-dev

COPY backend ./backend
COPY frontend ./frontend
COPY RAG資料庫 ./RAG資料庫

EXPOSE 8001
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8001"]
