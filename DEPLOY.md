# 部署到伺服器並用 ngrok 公開成網站

整個系統在伺服器上用 Docker 執行，ngrok 也跑在同一個 Docker 裡，把網站轉成一個公開的 https 網址。伺服器不需要開任何對外的 port。

> **公開前請務必設定密碼。** 系統是示範版，沒有真正的登入驗證：任何人點「我是醫生」就能看到所有病患訊息，也能一直呼叫 AI，消耗你的 OpenAI 額度。下面的步驟會讓網站先要求輸入帳號密碼。

---

## 1. 確認伺服器環境

SSH 登入伺服器後執行：

```bash
docker --version && docker compose version
```

兩行都有版本號就可以了。如果出現 `permission denied`，請管理員執行 `sudo usermod -aG docker $USER`，然後重新登入。

不需要 GPU：AI 對話用 OpenAI；影片檢查用的影像模型很小，用 CPU 就夠。

## 2. 下載程式

```bash
git clone -b demo https://github.com/xain0411/ansin-medical.git
cd ansin-medical
```

如果 repo 設為私人，git 會要求登入：帳號填 GitHub 帳號，密碼要填 GitHub 的 Personal Access Token（Settings → Developer settings → Personal access tokens），不是登入密碼。

## 3. 設定金鑰

建立 `.env`：可以照 README 的說明從 `.env.example` 複製再填，或直接從自己電腦傳上去：

```bash
# 在自己電腦的專案資料夾執行
scp .env A6000:~/ansin-medical/.env
```

再到 <https://dashboard.ngrok.com/> 取得兩樣東西，加到伺服器上 `.env` 的最後面：

| 項目 | 在 ngrok 網站的位置 |
|------|---------------------|
| `NGROK_AUTHTOKEN` | Getting Started → Your Authtoken |
| `NGROK_URL` | Domains（付費帳號可保留固定網域），填完整網址，例如 `https://ansin-demo.ngrok.app` |

```env
NGROK_AUTHTOKEN=你的 authtoken
NGROK_URL=https://ansin-demo.ngrok.app
```

## 4. 設定網站密碼

```bash
cp ngrok-policy.example.yml ngrok-policy.yml
nano ngrok-policy.yml
```

把 `demo:change-this-password` 改成你要的 `帳號:密碼`（請用英數字）。這個檔案不會被 git 追蹤，密碼不會外流。

## 5. 讓 Google 地圖允許新網址

到 Google Cloud Console → 憑證 → 地圖金鑰 → 網站限制，加入：

```
https://ansin-demo.ngrok.app/*
```

（換成你的網域。沒有加的話，地圖會出現「For development purposes only」。）

## 6. 啟動

```bash
docker compose --profile public up -d --build
```

第一次需要 10–20 分鐘（建置並下載約 2.8 GB 的影像模型）。用下面的指令確認 ngrok 有連上：

```bash
docker compose --profile public logs ngrok | tail -5
```

看到 `started tunnel` 和你的網址就完成了。用瀏覽器打開 `NGROK_URL`，輸入剛才設定的帳號密碼即可使用。

伺服器重新開機後，系統和 ngrok 都會自動啟動（前提是 Docker 服務有設定開機啟動，多數伺服器預設如此；可用 `systemctl is-enabled docker` 確認）。

---

## 日常操作

```bash
git pull && docker compose --profile public up -d --build   # 更新到最新版
docker compose --profile public logs -f backend             # 看後端訊息
docker compose --profile public down                        # 停止（資料保留）
docker compose --profile public down -v                     # 停止並清空資料（恢復成示範資料）
```

所有使用者共用同一份示範資料。展示前若想恢復乾淨狀態，用上面的 `down -v` 再重新啟動。

## 常見問題

| 狀況 | 解決方法 |
|------|---------|
| ngrok 紀錄出現 `authentication failed` | `NGROK_AUTHTOKEN` 填錯 |
| ngrok 紀錄提到網域無效或已被使用 | `NGROK_URL` 要和 ngrok 網站上保留的網域完全一致，包含 `https://`；同一個網域一次只能被一個 ngrok 使用 |
| ngrok 紀錄提到 traffic policy 錯誤 | 檢查 `ngrok-policy.yml` 的縮排，以及有沒有先從範本複製 |
| 伺服器上 8001 已被其他程式占用 | 在 `.env` 加 `APP_PORT=8002`；這只影響伺服器本機的 port，公開網址不變 |
| 想讓任何人都不用密碼就能進入 | 不建議。若確定要，刪掉 `docker-compose.yml` 中 `--traffic-policy-file` 那一行再重新啟動 |
