# 以病患為中心的智慧住院助理系統

住院病患、醫師、護理師與群眾志工四種角色共用的網頁系統：

- **醫聲相伴**：病患傳訊息給醫護人員，AI 依急迫度（TTAS L1–L5）分流給主治醫師、住院醫師或護理師。
- **AI 客服追問**：需求不清楚時 AI 會追問；判斷為危急時立即通知照護團隊。
- **查房前摘要**：每天早上 7:00 由 AI 整理每位病患過去 24 小時的需求，送給醫師。
- **長期情緒追蹤**：GAD-7 焦慮量表、留言與語音情緒、看「任意視界」前後的心情變化。
- **任意視界**：病患觀看世界各地即時攝影機與志工拍攝的療癒影片；志工上傳影片後由 AI 檢查是否符合任務。

---

## 快速開始

只需要安裝 **Docker Desktop**，不用另外裝 Python 或資料庫。Windows、macOS、Linux 步驟相同。

### 1. 安裝 Docker Desktop

到 <https://www.docker.com/products/docker-desktop/> 下載安裝後**打開它**，等左下角顯示 Engine running。

> Windows 第一次安裝時若提示要啟用 WSL 2，照指示安裝並重新開機。

### 2. 設定金鑰

在專案資料夾中，把 `.env.example` 複製一份並改名為 `.env`，填入金鑰：

| 金鑰 | 用途 | 沒填會怎樣 |
|------|------|-----------|
| `OPENAI_API_KEY` | 所有 AI 功能 | 訊息仍會送出，但不會分級、追問、產生摘要 |
| `GOOGLE_MAPS_API_KEY` | 任意視界的地圖 | 地圖區塊空白 |
| `WINDY_API_KEY` | 國外景觀攝影機（選填） | 只顯示台灣攝影機 |

<details>
<summary>金鑰怎麼申請</summary>

- **OpenAI**：<https://platform.openai.com/api-keys> 建立金鑰；帳戶需要先儲值。
- **Google 地圖**：<https://console.cloud.google.com/>
  1. 建立專案並綁定付款方式（有每月免費額度）。
  2. 在「API 和服務 → 程式庫」啟用 **Maps JavaScript API** 與 **Places API (New)**。
  3. 在「憑證」建立 API 金鑰，「應用程式限制」選「網站」，加入 `http://localhost:8001/*`。
- **Windy**：<https://api.windy.com/keys>（選填）。

</details>

### 3. 啟動

在專案資料夾開啟終端機（Windows 用 PowerShell），執行：

```bash
docker compose up -d --build
```

第一次會下載並建置，約 **10–20 分鐘**，需要約 **5 GB** 磁碟空間（含 AI 影像模型 2.8 GB）。之後再啟動只要幾秒。

### 4. 開始使用

瀏覽器打開 **<http://localhost:8001>**，選擇身分即可，不需要密碼。

---

## 示範操作

| 身分 | 帳號 | 可以試的功能 |
|------|------|-------------|
| 病患 | 王小明（503-B） | 「醫聲相伴」傳訊息 → AI 追問；「心情紀錄」填 GAD-7、看心情曲線；「任意視界」看攝影機 |
| 醫生 → 主治醫師 | 王主治醫師 | 處理 L1–L2 危急訊息；「查房摘要」按「立即產生」 |
| 醫生 → 住院醫師 | 林醫師 | 處理 L3 緊急訊息 |
| 護理師 | 李護理師 | 處理 L4–L5 訊息、AI 建議回覆 |
| 群眾 | 張大志 | 接拍攝任務、上傳影片、排行榜 |

建議用兩個瀏覽器視窗：一個登入病患、一個登入醫師或護理師。病患送出「胸口很悶，呼吸很喘」後，醫護畫面會即時跳出通知。

---

## 常用指令

```bash
docker compose logs -f backend   # 看後端訊息（Ctrl+C 離開）
docker compose down              # 關閉系統（資料會保留）
docker compose up -d             # 再次啟動
docker compose down -v           # 關閉並清空資料，下次啟動恢復成示範資料
```

修改 `.env` 後要執行 `docker compose up -d --force-recreate backend` 才會生效。

---

## 常見問題

| 狀況 | 解決方法 |
|------|---------|
| `docker: command not found` 或 `Cannot connect to the Docker daemon` | Docker Desktop 沒有安裝或沒有打開 |
| `port is already allocated`（8001 或 5432） | 有其他程式占用該 port。關掉該程式，或修改 `docker-compose.yml` 中 `ports` 冒號**左邊**的數字（例如 `"8002:8001"`，網址改為 `localhost:8002`） |
| 網頁打不開或很慢 | 剛啟動時後端需要約 30 秒；第一次啟動後的幾分鐘仍在背景下載 AI 模型，畫面可能較慢。稍等後重新整理，或用 `docker compose logs -f backend` 查看 |
| AI 回覆「暫時無法使用」 | `OPENAI_API_KEY` 沒填、填錯或額度不足；修改後重新建立容器（見上方） |
| 地圖出現「For development purposes only」或「尚未設定 Google 地圖金鑰」 | Google 地圖金鑰沒填，或金鑰的網站限制沒有加入 `http://localhost:8001/*` |
| 志工上傳影片後第一次檢查很慢 | AI 影像模型第一次載入中，之後就會變快 |

---

## 開發者說明

<details>
<summary>不用 Docker、直接在本機執行後端</summary>

需要 Python 3.11 以上與 [uv](https://docs.astral.sh/uv/)。資料庫仍用 Docker：

```bash
uv sync                      # 安裝套件（第一次）
docker compose up -d db      # 只啟動資料庫
uv run uvicorn backend.main:app --reload --port 8001
```

本機執行時 `.env` 需要加上 `DATABASE_URL=postgresql://ansin:ansin_dev@localhost:5432/ansin`。

</details>

- 部署到伺服器並用 ngrok 公開成網站：見 [DEPLOY.md](DEPLOY.md)。
- API 文件：系統啟動後打開 <http://localhost:8001/docs>
- 後端：`backend/`（FastAPI）；`routers/` 依功能分檔，`llm.py` 為所有 AI 呼叫的入口。
- 前端：`frontend/`（原生 HTML / CSS / JavaScript，無需建置）。
- 資料庫：PostgreSQL 16；第一次啟動時自動建表並載入 `backend/fake_db.py` 的示範資料。
- AI 提示詞：見 `prompts.md`。
