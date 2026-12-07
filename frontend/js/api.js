// frontend/js/api.js — API 呼叫封裝層
// 所有 API 呼叫集中在這裡，方便之後修改 base URL

const BASE_URL = "";  // 同源，不需要加 http://localhost:8000

// 伺服器回傳錯誤（4xx/5xx）時丟出例外，讓呼叫端顯示失敗，而不是誤報成功
async function _json(res) {
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).detail || ''; } catch {}
    throw new Error(detail || `HTTP ${res.status}`);
  }
  return res.json();
}

const api = {
  // ── AUTH ─────────────────────────────────────
  async login(userId, password, bed = "") {
    const res = await fetch(`${BASE_URL}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: userId, password, bed }),
    });
    if (!res.ok) throw new Error("登入失敗");
    return _json(res);
  },

  // ── 任意視界 ─────────────────────────────────
  async createSpotRequest(location, description, specialReqs, requestedBy, lat, lng) {
    const res = await fetch(`${BASE_URL}/api/spot-request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        location,
        description,
        special_requirements: specialReqs,
        requested_by: requestedBy,
        lat: lat,
        lng: lng,
      }),
    });
    return _json(res);
  },

  /**
   * 取得預設多城市攝影機清單
   * @returns {Promise<{cameras: Array, total: number}>}
   */
  async getTwipcamPresets() {
    const res = await fetch(`${BASE_URL}/api/twipcam/presets`);
    if (!res.ok) throw new Error("Twipcam presets 失敗");
    return _json(res);
  },

  async getTherapeuticChannels() {
    const res = await fetch(`${BASE_URL}/api/therapeutic-channels`);
    if (!res.ok) throw new Error("療癒精選載入失敗");
    return _json(res);
  },

  async getWindyWebcams() {
    // 不帶座標 → 後端使用多地點搜尋（東京、京都、首爾、香港、富士山等）
    const res = await fetch(`${BASE_URL}/api/windy/webcams`);
    if (!res.ok) return { cameras: [] };
    return _json(res);
  },

  /**
   * 取得 MJPEG proxy URL（直接貼給 <img src=>）
   * @param {string} camId Twipcam 攝影機 ID
   * @returns {string} proxy URL
   */
  getCamProxyUrl(camId) {
    return `${BASE_URL}/api/cam-proxy/${encodeURIComponent(camId)}`;
  },

  // ── 醫聲相伴（病患端）───────────────────────
  async getPatientMessages(patientId) {
    const res = await fetch(`${BASE_URL}/api/messages/${patientId}`);
    return _json(res);
  },

  async sendPatientMessage(patientId, bed, emotion, text = "", doctorId = null, _unused = null, ttasLevel = 3, ttasCategory = "常規護理", ttasSummary = "", ttasFullResult = null) {
    const body = { patient_id: patientId, bed, emotion, text, doctor_id: doctorId,
                   ttas_level: ttasLevel, ttas_category: ttasCategory, ttas_summary: ttasSummary,
                   nrs_estimated: ttasFullResult?.nrs_estimated ?? null,
                   bsrs_estimated: ttasFullResult?.bsrs_estimated ?? null,
                   pcs_level: ttasFullResult?.pcs_level ?? null,
                   urgency_flags: ttasFullResult?.urgency_flags ?? [],
                   self_harm_detected: ttasFullResult?.self_harm_detected ?? false,
                   ttas_reasoning: ttasFullResult?.ttas_reasoning ?? ttasFullResult?.reasoning ?? "",
                   route: ttasFullResult?.route ?? "" };
    const res = await fetch(`${BASE_URL}/api/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return _json(res);
  },

  // ── 醫聲相伴（醫生端）───────────────────────
  async getPendingPatients(hospital = "", doctorType = "", doctorId = "") {
    const params = new URLSearchParams();
    if (hospital)   params.set('hospital',    hospital);
    if (doctorType) params.set('doctor_type', doctorType);
    if (doctorId)   params.set('doctor_id',   doctorId);
    const qs = params.toString();
    const res = await fetch(`${BASE_URL}/api/doctor/pending${qs ? '?' + qs : ''}`);
    return _json(res);
  },

  async getPatientByBed(bed) {
    const res = await fetch(`${BASE_URL}/api/doctor/patient/${encodeURIComponent(bed)}`);
    return _json(res);
  },

  async sendDoctorReply(messageId, replyText, replyEta = "") {
    const res = await fetch(`${BASE_URL}/api/doctor/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message_id: messageId, reply_text: replyText, reply_eta: replyEta }),
    });
    return _json(res);
  },

  async empathyRewrite(rawText, patientEmotion = '', history = []) {
    const res = await fetch(`${BASE_URL}/api/llm/empathy-rewrite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_text: rawText, patient_emotion: patientEmotion, history }),
    });
    return _json(res);
  },

  async getMessageHistory(bed, limit = 5) {
    const res = await fetch(`${BASE_URL}/api/messages/history?bed=${encodeURIComponent(bed)}&limit=${limit}`);
    return _json(res);
  },

  // ── 群眾端 ───────────────────────────────────
  async getCrowdTasks() {
    const res = await fetch(`${BASE_URL}/api/crowd/tasks`);
    return _json(res);
  },

  async getCrowdVideos() {
    const res = await fetch(`${BASE_URL}/api/crowd/videos`);
    return _json(res);
  },

  async getCrowdStats(userId) {
    const res = await fetch(`${BASE_URL}/api/crowd/stats/${userId}`);
    return _json(res);
  },

  /**
   * 上傳影片（真實 multipart/form-data，帶進度回調）
   * @param {string} taskId 對應的任務 ID
   * @param {File} file 影片 File 物件
   * @param {function(number): void} onProgress 進度回調 0~100
   * @returns {Promise<{success:boolean, video_url:string, points_earned:number}>}
   */
  async getLeaderboard(period = "weekly") {
    const res = await fetch(`${BASE_URL}/api/leaderboard/${period}`);
    return _json(res);
  },

  async getUserRewards(userId) {
    const res = await fetch(`${BASE_URL}/api/leaderboard/rewards/${encodeURIComponent(userId)}`);
    return _json(res);
  },

  uploadVideo(taskId, file, onProgress = null) {
    return new Promise((resolve, reject) => {
      const formData = new FormData();
      formData.append("task_id", taskId);
      formData.append("file", file);
      // 帶上登入用戶 ID，讓後端分別計算個人成就
      const uid = (typeof state !== 'undefined' && state.currentUser?.id) || "crowd_001";
      formData.append("user_id", uid);

      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${BASE_URL}/api/crowd/upload`);

      // 進度事件
      if (onProgress && xhr.upload) {
        xhr.upload.addEventListener("progress", (e) => {
          if (e.lengthComputable) {
            onProgress(Math.round((e.loaded / e.total) * 100));
          }
        });
      }

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(JSON.parse(xhr.responseText));
        } else {
          reject(new Error(`上傳失敗：${xhr.status}`));
        }
      };
      xhr.onerror = () => reject(new Error("網路錯誤"));
      xhr.send(formData);
    });
  },

};
