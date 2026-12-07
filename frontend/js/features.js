// frontend/js/features.js — demo 新功能前端
//   1. AI 客服多輪追問（病患端「醫聲相伴」送出訊息時開啟）
//   2. 24 小時需求摘要（醫師端「查房摘要」）
//   3. 長期情緒追蹤（病患端「心情紀錄」、醫師端「長期心理追蹤」、任意視界前後心情）
// 依賴 app.js 的全域：state、showToast、goTo、openDoctorReply、_MIC

const _esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function _post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                               body: JSON.stringify(body || {}) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`);
  return r.json();
}
async function _get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function _modal(id, title, subtitle, color, bodyHtml, width = 460) {
  document.getElementById(id)?.remove();
  const m = document.createElement('div');
  m.id = id;
  m.className = 'fx-overlay';
  m.innerHTML = `
    <div class="fx-modal" style="width:min(94vw,${width}px)">
      <div class="fx-head" style="background:${color}">
        <div><div class="fx-title">${title}</div><div class="fx-sub">${subtitle}</div></div>
        <button class="fx-close" aria-label="關閉">✕</button>
      </div>
      <div class="fx-body">${bodyHtml}</div>
    </div>`;
  document.body.appendChild(m);
  m.querySelector('.fx-close').onclick = () => m.remove();
  return m;
}

const _LV = {
  1: ['#b71c1c', '🔴 L1 復甦急救'], 2: ['#e53935', '🟠 L2 危急'], 3: ['#ff6f00', '🟡 L3 緊急'],
  4: ['#c79100', '🟢 L4 次緊急'], 5: ['#757575', '⚪ L5 非緊急'],
};

// ════════════════════════════════════════════════════════
// 1. AI 客服多輪追問
// ════════════════════════════════════════════════════════
let _intake = null;  // { sessionId, emotion, busy }

function openIntakeChat(firstText, emotion, viaVoice) {
  _intake = { sessionId: null, emotion, busy: false };
  const m = _modal('intakeModal', '🤖 AI 護理客服', '先幫您把需求問清楚，再轉給對的醫護人員',
    'linear-gradient(135deg,#38b27a,#2d8f61)', `
      <div id="intakeLevel" class="fx-level" style="display:none"></div>
      <div id="intakeLog" class="fx-chat"></div>
      <div id="intakeInputRow" class="fx-input-row">
        <input id="intakeInput" class="fx-input" placeholder="輸入回覆…" />
        <button id="intakeVoice" class="fx-icon-btn" title="語音輸入">${typeof _MIC !== 'undefined' ? _MIC : '🎤'}</button>
        <button id="intakeSend" class="fx-send">送出</button>
      </div>
      <div class="fx-row-between">
        <button id="intakeSubmitNow" class="fx-link-btn">不用再問了，直接送出 →</button>
        <span class="fx-hint">AI 判讀僅供分流參考，非臨床診斷</span>
      </div>`);
  const input = m.querySelector('#intakeInput');
  m.querySelector('#intakeSend').onclick = () => _intakeSend(input.value, false);
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) _intakeSend(input.value, false); };
  m.querySelector('#intakeVoice').onclick = () => _intakeVoice();
  m.querySelector('#intakeSubmitNow').onclick = () => _intakeSubmitNow();
  _intakeSend(firstText, viaVoice);
}

function _intakeBubble(role, text) {
  const log = document.getElementById('intakeLog');
  if (!log) return null;
  const b = document.createElement('div');
  b.className = `fx-bubble ${role}`;
  b.innerHTML = _esc(text).replace(/\n/g, '<br>');
  log.appendChild(b);
  log.scrollTop = log.scrollHeight;
  return b;
}

function _intakeShowLevel(t, aiOk = true) {
  const el = document.getElementById('intakeLevel');
  if (!el || !t) return;
  if (!aiOk) {
    el.style.display = 'flex';
    el.style.borderColor = '#9e9e9e';
    el.innerHTML = '<span style="color:#616161;font-weight:800">⚙️ AI 暫時無法使用</span><span>已保守處理，直接通知照護團隊</span>';
    return;
  }
  const [color, name] = _LV[t.ttas_level] || _LV[3];
  el.style.display = 'flex';
  el.style.borderColor = color;
  el.innerHTML = `<span style="color:${color};font-weight:800">${name}</span>
    <span>${_esc(t.summary || '')}</span>
    ${t.self_harm_detected ? '<span class="fx-tag-red">需要心理支持</span>' : ''}`;
}

async function _intakeSend(text, viaVoice) {
  text = (text || '').trim();
  if (!text || !_intake || _intake.busy) return;
  _intake.busy = true;
  const input = document.getElementById('intakeInput');
  if (input) input.value = '';
  _intakeBubble('patient', text);
  const thinking = _intakeBubble('ai thinking', 'AI 正在判讀急迫度…');
  try {
    const r = await _post('/api/intake/message', {
      patient_id: state.currentUser?.id || 'patient_503B', session_id: _intake.sessionId,
      text, emotion: _intake.emotion, via_voice: !!viaVoice,
    });
    thinking?.remove();
    _intake.sessionId = r.session_id;
    _intakeShowLevel(r.triage, r.ai_available !== false);
    _intakeBubble(r.status === 'escalated' ? 'ai urgent' : 'ai', r.reply);
    if (r.status !== 'asking') _intakeFinish(r);
  } catch (e) {
    thinking?.remove();
    _intakeBubble('ai urgent', `送出失敗：${e.message}，請稍後再試或直接按呼叫鈴。`);
  } finally {
    if (_intake) _intake.busy = false;
  }
}

async function _intakeSubmitNow() {
  if (!_intake?.sessionId || _intake.busy) return;
  _intake.busy = true;
  try {
    const r = await _post(`/api/intake/${_intake.sessionId}/submit?emotion=${encodeURIComponent(_intake.emotion || '')}`);
    if (r.reply) _intakeBubble('ai', r.reply);
    _intakeFinish(r);
  } catch (e) {
    showToast('⚠️ 送出失敗：' + e.message);
  } finally {
    if (_intake) _intake.busy = false;
  }
}

function _intakeFinish(r) {
  document.getElementById('intakeInputRow')?.remove();
  document.getElementById('intakeSubmitNow')?.remove();
  const log = document.getElementById('intakeLog');
  const done = document.createElement('button');
  done.className = 'fx-primary';
  done.textContent = r.status === 'escalated' ? '我知道了，醫護人員馬上就到' : '完成';
  done.onclick = () => document.getElementById('intakeModal')?.remove();
  log?.after(done);
  _intake = null;
  if (typeof loadPatientMessages === 'function') loadPatientMessages();
}

function _intakeVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showToast('⚠️ 此瀏覽器不支援語音輸入，請使用 Chrome'); return; }
  const rec = new SR();
  rec.lang = 'zh-TW';
  rec.interimResults = false;
  showToast('🎙 請說話…');
  rec.onresult = (e) => _intakeSend(e.results[0][0].transcript, true);
  rec.onerror = () => showToast('⚠️ 語音辨識失敗，請再試一次');
  rec.start();
}

// ════════════════════════════════════════════════════════
// 2. 24 小時需求摘要（醫師端）
// ════════════════════════════════════════════════════════
async function refreshSummaryBadge() {
  const id = state.currentUser?.id;
  const badge = document.getElementById('summaryBadge');
  if (!id || !badge) return;
  try {
    const d = await _get(`/api/summaries/${id}`);
    badge.textContent = d.unread;
    badge.style.display = d.unread ? 'inline-block' : 'none';
  } catch { /* 摘要服務暫時無法使用時不顯示徽章 */ }
}

async function openSummaryPanel() {
  const id = state.currentUser?.id;
  const m = _modal('summaryModal', '📋 查房前摘要', 'AI 整理每位病患過去 24 小時的需求與疑問',
    'linear-gradient(135deg,#5b8dd9,#3a6dbf)', `
      <div class="fx-row-between" style="margin-bottom:10px">
        <span id="summarySchedule" class="fx-hint"></span>
        <button id="summaryGenerate" class="fx-send">⚡ 立即產生</button>
      </div>
      <div id="summaryList" class="fx-scroll"><div class="fx-hint">載入中…</div></div>`, 620);
  m.querySelector('#summaryGenerate').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'AI 整理中…';
    try {
      const r = await _post(`/api/summaries/generate?doctor_id=${encodeURIComponent(id)}`);
      if (r.errors?.length) showToast('⚠️ ' + r.errors[0], 5000);
      else if (!r.created) showToast('過去 24 小時沒有病患提出新需求');
      else showToast(`✅ 已產生 ${r.created} 位病患的摘要`);
    } catch (err) {
      showToast('⚠️ 產生失敗：' + err.message);
    }
    btn.disabled = false;
    btn.textContent = '⚡ 立即產生';
    _renderSummaries(id);
  };
  await _renderSummaries(id);
  _post(`/api/summaries/${id}/read`).then(refreshSummaryBadge).catch(() => {});
}

async function _renderSummaries(doctorId) {
  const list = document.getElementById('summaryList');
  if (!list) return;
  let d;
  try { d = await _get(`/api/summaries/${doctorId}`); }
  catch (e) { list.innerHTML = `<div class="fx-hint">載入失敗：${_esc(e.message)}</div>`; return; }
  document.getElementById('summarySchedule').textContent = '⏰ ' + d.schedule;
  if (!d.summaries.length) {
    list.innerHTML = '<div class="fx-empty">還沒有摘要。按「立即產生」可整理目前的 24 小時資料。</div>';
    return;
  }
  const sec = (icon, name, items) => items?.length
    ? `<div class="fx-sum-sec"><b>${icon} ${name}</b><ul>${items.map((i) => `<li>${_esc(i)}</li>`).join('')}</ul></div>` : '';
  list.innerHTML = d.summaries.map((s) => {
    const c = s.content || {};
    const at = new Date(s.created_at);
    return `<div class="fx-sum-card ${s.read ? '' : 'unread'}">
      <div class="fx-row-between">
        <b>${_esc(s.patient_name)}（${_esc(s.bed)} 床）</b>
        <span class="fx-hint">${at.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          ・${s.trigger === 'scheduled' ? '自動' : '手動'}</span>
      </div>
      <div class="fx-headline">${_esc(c.headline)}</div>
      ${sec('🙋', '需求', c.needs)}${sec('🩺', '症狀回報', c.symptoms)}
      ${sec('❓', '主要疑問', c.questions)}${sec('⏳', '尚未處理', c.pending)}
      ${c.mood ? `<div class="fx-sum-sec"><b>💭 情緒</b> ${_esc(c.mood)}</div>` : ''}
    </div>`;
  }).join('');
}

// ════════════════════════════════════════════════════════
// 3. 長期情緒追蹤
// ════════════════════════════════════════════════════════
const _MOOD_FACES = ['😣', '😟', '😐', '🙂', '😄'];

function askMood(title, onDone) {
  const m = _modal('moodAskModal', title, '點一下最接近的表情（可略過）',
    'linear-gradient(135deg,#8e7cc3,#6a5aa8)', `
      <div class="fx-faces">${_MOOD_FACES.map((f, i) =>
        `<button class="fx-face" data-v="${i + 1}">${f}</button>`).join('')}</div>
      <button class="fx-link-btn" id="moodSkip">略過</button>`, 380);
  const finish = (v) => { m.remove(); onDone(v); };
  m.querySelectorAll('.fx-face').forEach((b) => (b.onclick = () => finish(+b.dataset.v)));
  m.querySelector('#moodSkip').onclick = () => finish(null);
  m.querySelector('.fx-close').onclick = () => finish(null);
}

// 任意視界：進入前、離開後各問一次心情，用來比較使用前後的變化
let _visionViewId = null;
function _visionEnter() {
  const pid = state.currentUser?.id;
  if (!pid || state.currentUser?.role !== 'patient') return;
  askMood('進入任意視界前，現在心情如何？', async (v) => {
    try { _visionViewId = (await _post('/api/vision/views', { patient_id: pid, mood_before: v })).view_id; }
    catch { _visionViewId = null; }
  });
}
function _visionLeave() {
  if (!_visionViewId) return;
  const id = _visionViewId;
  _visionViewId = null;
  askMood('看完任意視界，現在心情如何？', (v) => {
    _post(`/api/vision/views/${id}/end`, { mood_after: v }).catch(() => {});
    if (v) showToast('💜 謝謝您的回饋，已記錄到心情曲線');
  });
}

// 病患端「心情紀錄」：GAD-7 問卷 / 心情曲線 / 語音情緒同意
async function openMoodCenter(tab = 'chart') {
  const m = _modal('moodCenter', '💜 心情紀錄', '追蹤住院期間的心理感受變化',
    'linear-gradient(135deg,#8e7cc3,#6a5aa8)', `
      <div class="fx-tabs">
        <button data-tab="chart">我的心情曲線</button>
        <button data-tab="gad7">填寫心情問卷</button>
        <button data-tab="consent">語音情緒設定</button>
      </div>
      <div id="moodTabBody"></div>`, 560);
  m.querySelectorAll('.fx-tabs button').forEach((b) => (b.onclick = () => _moodTab(b.dataset.tab)));
  _moodTab(tab);
}

async function _moodTab(tab) {
  document.querySelectorAll('#moodCenter .fx-tabs button').forEach((b) =>
    b.classList.toggle('active', b.dataset.tab === tab));
  const body = document.getElementById('moodTabBody');
  const pid = state.currentUser?.id || 'patient_503B';
  if (tab === 'chart') {
    body.innerHTML = `<div id="patientMoodViz"></div>`;
    const d = await _get(`/api/mood/${pid}/timeline`);
    _renderMoodViz('patientMoodViz', d, { forPatient: true, title: '我的心情變化' });
  } else if (tab === 'gad7') {
    const q = await _get('/api/gad7/questions');
    body.innerHTML = `<div class="fx-hint" style="margin-bottom:8px">GAD-7 焦慮量表・${_esc(q.note)}</div>
      <div class="fx-scroll" style="max-height:52vh">${q.items.map((it) => `
        <div class="fx-q"><div class="fx-q-text">${it.index + 1}. ${_esc(it.text)}</div>
          <div class="fx-q-opts">${it.options.map((o, i) => `
            <label><input type="radio" name="gad7${it.index}" value="${i}"> ${_esc(o)}</label>`).join('')}</div>
        </div>`).join('')}</div>
      <button class="fx-primary" id="gad7Submit">送出問卷</button>`;
    document.getElementById('gad7Submit').onclick = async () => {
      const answers = q.items.map((it) => {
        const c = document.querySelector(`input[name="gad7${it.index}"]:checked`);
        return c ? +c.value : null;
      });
      const missing = answers.findIndex((a) => a === null);
      if (missing >= 0) { showToast(`⚠️ 第 ${missing + 1} 題還沒作答`); return; }
      try {
        const r = await _post('/api/gad7', { patient_id: pid, answers });
        showToast(`✅ 已送出：焦慮程度 ${r.score}/21（${r.band}）`, 4000);
        _moodTab('chart');
      } catch (e) { showToast('⚠️ 送出失敗：' + e.message); }
    };
  } else {
    const { consent } = await _get(`/api/mood/consent/${pid}`);
    body.innerHTML = `
      <div class="fx-consent">
        <p>開啟後，您在「醫聲相伴」用<b>語音輸入</b>的內容，會在轉成文字後由 AI 分析情緒，
           記錄到您的心情曲線，讓照護團隊更了解您住院期間的感受。</p>
        <ul><li>只分析轉出來的文字，不保存錄音檔。</li>
            <li>只有您的照護團隊看得到。</li>
            <li>隨時可以關閉；關閉後語音內容不再納入情緒紀錄。</li></ul>
        <label class="fx-switch"><input type="checkbox" id="voiceConsent" ${consent ? 'checked' : ''}>
          <span>我同意語音情緒分析</span></label>
      </div>`;
    document.getElementById('voiceConsent').onchange = async (e) => {
      await _post('/api/mood/consent', { patient_id: pid, consent: e.target.checked });
      showToast(e.target.checked ? '✅ 已開啟語音情緒分析' : '已關閉語音情緒分析');
    };
  }
}

// ════════════════════════════════════════════════════════
// 長期情緒追蹤：一句重點 + 三個數字卡 + 三張共用時間軸的小圖
// （GAD-7 0–21、心情 0–100、任意視界 1–5 單位不同，各自一張圖，不共用 y 軸）
// ════════════════════════════════════════════════════════
const _MV = { ink: '#191919', muted: '#666666', grid: '#ececec', accent: '#6a4ce2', warn: '#c62828' };
const _GAD_BANDS = [[0, 4, '極輕微', '#ffffff'], [5, 9, '輕度', '#f7f7f7'],
                    [10, 14, '中度', '#efefef'], [15, 21, '重度', '#e5e5e5']];
const _FACES = ['😣', '😟', '😐', '🙂', '😄'];
const _mvCharts = {};  // 容器 id → Chart 實例陣列

const _ts = (x) => new Date(x).getTime();
const _fmtTime = (v) => new Date(v).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hour12: false });

function _moodLevelText(score) {
  return score < 40 ? '偏低' : score < 70 ? '普通' : '不錯';
}

// 一句話重點：讓看的人不用讀圖就知道發生什麼事
function _moodHeadline(d, forPatient) {
  const parts = [];
  const g = d.gad7_latest;
  if (g) parts.push(`焦慮${g.band}（GAD-7 ${g.score} 分）${!forPatient && g.needs_followup ? '，建議進一步評估' : ''}`);
  const m = d.moods[d.moods.length - 1];
  if (m) parts.push(`最近心情${_moodLevelText(m.score)}（${m.label}）`);
  const e = d.vision_effect;
  if (e) {
    const c = e.avg_change;
    parts.push(c > 0 ? `看任意視界後心情平均提升 ${c} 分`
      : c < 0 ? `看任意視界後心情平均下降 ${-c} 分` : '看任意視界前後心情沒有明顯變化');
  }
  return parts.join('；');
}

function _moodTiles(d, forPatient) {
  const tiles = [];
  const g = d.gad7_latest;
  if (g) {
    const prev = d.gad7.length > 1 ? d.gad7[d.gad7.length - 2].score : null;
    const delta = prev == null ? '' : g.score > prev ? `較上次 ↑${g.score - prev}` : g.score < prev ? `較上次 ↓${prev - g.score}` : '與上次相同';
    tiles.push(`<div class="mv-tile"><div class="mv-tile-k">焦慮（GAD-7）</div>
      <div class="mv-tile-v">${g.score}<small>/21</small></div>
      <div class="mv-tile-s">${g.band}${delta ? '・' + delta : ''}</div>
      ${!forPatient && g.needs_followup ? '<div class="mv-flag">⚠️ ≥10 分，建議評估</div>' : ''}</div>`);
  }
  const m = d.moods[d.moods.length - 1];
  if (m) {
    const week = d.moods.filter((x) => _ts(x.at) > Date.now() - 7 * 864e5);
    const avg = week.length ? Math.round(week.reduce((a, x) => a + x.score, 0) / week.length) : null;
    tiles.push(`<div class="mv-tile"><div class="mv-tile-k">最近心情</div>
      <div class="mv-tile-v">${m.score}<small>/100</small></div>
      <div class="mv-tile-s">${_esc(m.label)}${avg != null ? `・7 天平均 ${avg}` : ''}</div></div>`);
  }
  const e = d.vision_effect;
  if (e) {
    const sign = e.avg_change > 0 ? '+' : '';
    tiles.push(`<div class="mv-tile"><div class="mv-tile-k">任意視界效果</div>
      <div class="mv-tile-v">${sign}${e.avg_change}<small> 分</small></div>
      <div class="mv-tile-s">平均 ${e.avg_before} → ${e.avg_after}（${e.sessions} 次）</div></div>`);
  }
  return tiles.join('');
}

// 共用時間軸範圍：三張圖左右對齊，才能上下比較同一時間發生的事
function _moodRange(d) {
  const xs = [...d.gad7, ...d.moods, ...d.vision_views.filter((v) => v.after)].map((r) => _ts(r.at));
  if (!xs.length) return null;
  let lo = Math.min(...xs), hi = Math.max(...xs);
  const pad = Math.max((hi - lo) * 0.06, 3600e3);
  lo -= pad; hi += pad;
  const sameDay = hi - lo < 36 * 3600e3;
  const fmt = (v) => sameDay
    ? new Date(v).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false })
    : new Date(v).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric' });
  return { lo, hi, fmt };
}

function _baseOptions(range, showX, yOpts, tooltipLabel) {
  return {
    responsive: true, maintainAspectRatio: false, animation: false,
    layout: { padding: { top: 6, right: 6 } },
    interaction: { mode: 'nearest', intersect: false, axis: 'x' },
    plugins: {
      legend: { display: false },
      tooltip: { displayColors: false, callbacks: {
        title: (it) => _fmtTime(it[0].parsed.x), label: tooltipLabel } },
    },
    scales: {
      x: { type: 'linear', min: range.lo, max: range.hi, grid: { color: _MV.grid },
           ticks: { display: showX, maxTicksLimit: 5, color: _MV.muted, font: { size: 10 }, callback: range.fmt } },
      y: { grid: { color: _MV.grid }, ticks: { color: _MV.muted, font: { size: 10 } }, ...yOpts },
    },
  };
}

// GAD-7 嚴重度區間底色＋右側文字
const _gadBandsPlugin = {
  id: 'gadBands',
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea: a, scales: { y } } = chart;
    ctx.save();
    for (const [lo, hi, name, fill] of _GAD_BANDS) {
      const top = y.getPixelForValue(hi + 0.5 > 21 ? 21 : hi + 0.5), bot = y.getPixelForValue(lo === 0 ? 0 : lo - 0.5);
      ctx.fillStyle = fill; ctx.fillRect(a.left, top, a.right - a.left, bot - top);
      if (bot - top > 11) {
        ctx.fillStyle = _MV.muted; ctx.font = '10px sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText(name, a.right - 4, (top + bot) / 2);
      }
    }
    ctx.restore();
  },
};

// 任意視界：每次一條「進入前 → 看完」的線段（啞鈴圖）
const _dumbbellPlugin = {
  id: 'dumbbell',
  beforeDatasetsDraw(chart) {
    const { ctx, scales: { x, y } } = chart;
    ctx.save(); ctx.strokeStyle = _MV.accent; ctx.lineWidth = 2;
    for (const p of chart.data.datasets[1].data) {
      if (p.before == null) continue;
      ctx.beginPath();
      ctx.moveTo(x.getPixelForValue(p.x), y.getPixelForValue(p.before));
      ctx.lineTo(x.getPixelForValue(p.x), y.getPixelForValue(p.y));
      ctx.stroke();
    }
    ctx.restore();
  },
};

function _renderMoodViz(containerId, d, { forPatient = false, large = false, expandable = true, title = '' } = {}) {
  const box = document.getElementById(containerId);
  if (!box) return;
  (_mvCharts[containerId] || []).forEach((c) => c.destroy());
  _mvCharts[containerId] = [];
  const range = _moodRange(d);
  const consent = forPatient ? '' : `<div class="mv-note">語音情緒分析：${d.voice_consent ? '病患已同意' : '病患未同意'}</div>`;
  if (!range) {
    box.innerHTML = `<div class="fx-hint mv-empty">尚無心情紀錄（填寫 GAD-7、留言或看完任意視界後會出現）</div>${consent}`;
    return;
  }
  const h = large ? 150 : 92;
  const panel = (key, name, unit, legend) => `
    <div class="mv-panel"><div class="mv-panel-head"><b>${name}</b><span>${unit}</span>${legend || ''}</div>
      <div style="position:relative;height:${h}px"><canvas data-mv="${key}"></canvas></div></div>`;
  box.innerHTML = `
    <div class="mv-top">
      <div class="mv-headline">${_esc(_moodHeadline(d, forPatient))}</div>
      ${expandable ? '<button class="mv-expand" title="放大檢視" aria-label="放大檢視">⤢</button>' : ''}
    </div>
    <div class="mv-tiles">${_moodTiles(d, forPatient)}</div>
    ${panel('gad', '焦慮 GAD-7', '0–21 分，越高越焦慮')}
    ${panel('mood', '留言／語音心情', '0–100 分，越高越好',
      '<span class="mv-legend"><i class="mv-dot"></i>留言 <i class="mv-tri"></i>語音</span>')}
    ${panel('vision', '任意視界前後心情', '1–5 分',
      '<span class="mv-legend"><i class="mv-ring"></i>進入前 <i class="mv-dot"></i>看完</span>')}
    ${consent}`;
  box.querySelector('.mv-expand')?.addEventListener('click', () => _openMoodExpand(d, forPatient, title));

  const cv = (k) => box.querySelector(`canvas[data-mv="${k}"]`);
  const charts = _mvCharts[containerId];
  const point = { pointRadius: 5, pointHoverRadius: 7, pointBorderColor: '#fff', pointBorderWidth: 1.5, pointHitRadius: 10 };

  charts.push(new Chart(cv('gad'), {
    type: 'line', plugins: [_gadBandsPlugin],
    data: { datasets: [{ data: d.gad7.map((g) => ({ x: _ts(g.at), y: g.score })),
      borderColor: _MV.accent, backgroundColor: _MV.accent, borderWidth: 2, tension: 0, ...point }] },
    options: _baseOptions(range, false, { min: 0, max: 21, ticks: { stepSize: 5, color: _MV.muted, font: { size: 10 } } },
      (it) => `GAD-7 ${it.parsed.y} 分（${_GAD_BANDS.find((b) => it.parsed.y <= b[1])[2]}）`),
  }));
  if (!d.gad7.length) cv('gad').closest('.mv-panel').insertAdjacentHTML('beforeend', '<div class="mv-none">尚未填寫 GAD-7</div>');

  charts.push(new Chart(cv('mood'), {
    type: 'line',
    data: { datasets: [{ data: d.moods.map((m) => ({ x: _ts(m.at), y: m.score, label: m.label, source: m.source })),
      borderColor: _MV.accent, backgroundColor: _MV.accent, borderWidth: 2, tension: 0, ...point,
      pointStyle: d.moods.map((m) => (m.source === 'voice' ? 'triangle' : 'circle')),
      pointRadius: d.moods.map((m) => (m.source === 'voice' ? 7 : 5)) }] },
    options: _baseOptions(range, false, { min: 0, max: 100, ticks: { stepSize: 50, color: _MV.muted, font: { size: 10 } } },
      (it) => `${it.raw.source === 'voice' ? '語音' : '留言'}：${it.parsed.y} 分（${it.raw.label}）`),
  }));
  if (!d.moods.length) cv('mood').closest('.mv-panel').insertAdjacentHTML('beforeend', '<div class="mv-none">尚無留言或語音心情</div>');

  const views = d.vision_views.filter((v) => v.after);
  charts.push(new Chart(cv('vision'), {
    type: 'scatter', plugins: [_dumbbellPlugin],
    data: { datasets: [
      { data: views.filter((v) => v.before).map((v) => ({ x: _ts(v.at), y: v.before })),
        backgroundColor: '#fff', borderColor: _MV.accent, borderWidth: 2, pointRadius: 6, pointHoverRadius: 8, pointHitRadius: 10 },
      { data: views.map((v) => ({ x: _ts(v.at), y: v.after, before: v.before })),
        backgroundColor: _MV.accent, borderColor: '#fff', borderWidth: 1.5, pointRadius: 7, pointHoverRadius: 9, pointHitRadius: 10 },
    ] },
    options: (() => {
      const o = _baseOptions(range, true, { min: 0.5, max: 5.5,
        afterBuildTicks: (ax) => { ax.ticks = [1, 3, 5].map((v) => ({ value: v })); },
        ticks: { color: _MV.muted, font: { size: 12 }, callback: (v) => _FACES[v - 1] || '' } },
        (it) => {
          const p = it.raw;
          if (it.datasetIndex === 0) return `進入前 ${p.y}`;
          return p.before != null ? `進入前 ${p.before} → 看完 ${p.y}（${p.y - p.before >= 0 ? '+' : ''}${p.y - p.before}）` : `看完 ${p.y}（進入前略過）`;
        });
      o.interaction = { mode: 'nearest', intersect: false };
      return o;
    })(),
  }));
  if (!views.length) cv('vision').closest('.mv-panel').insertAdjacentHTML('beforeend', '<div class="mv-none">尚未使用任意視界</div>');
}

// 放大檢視：較大的圖＋資料明細表
function _openMoodExpand(d, forPatient, title) {
  const rows = [
    ...d.gad7.map((g) => [g.at, '焦慮 GAD-7', `${g.score}/21`, _GAD_BANDS.find((b) => g.score <= b[1])[2]]),
    ...d.moods.map((m) => [m.at, m.source === 'voice' ? '語音心情' : '留言心情', `${m.score}/100`, m.label]),
    ...d.vision_views.filter((v) => v.after).map((v) => [v.at, '任意視界', v.before != null ? `${v.before} → ${v.after}` : `看完 ${v.after}`,
      v.before != null ? (v.after > v.before ? '變好' : v.after < v.before ? '變差' : '不變') : '進入前略過']),
  ].sort((a, b) => _ts(b[0]) - _ts(a[0]));
  _modal('moodExpand', '🧠 長期心理追蹤', title || '住院期間的心理變化',
    'linear-gradient(135deg,#7c6bc4,#5b4ba8)', `
      <div id="moodExpandViz"></div>
      <details class="mv-table-wrap" open><summary>資料明細（${rows.length} 筆，新到舊）</summary>
        <table class="mv-table"><thead><tr><th>時間</th><th>項目</th><th>分數</th><th>說明</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${_fmtTime(r[0])}</td><td>${r[1]}</td><td>${r[2]}</td><td>${_esc(r[3] || '')}</td></tr>`).join('')}</tbody></table>
      </details>`, 860);
  _renderMoodViz('moodExpandViz', d, { forPatient, large: true, expandable: false });
}

// 醫師端「長期心理追蹤」卡片（掛在病患回覆頁左欄）
async function renderMoodTracking(bed) {
  const box = document.getElementById('moodTrackViz');
  if (!box) return;
  box.innerHTML = '<div class="fx-hint">載入中…</div>';
  try {
    const d = await _get(`/api/mood/by-bed/${encodeURIComponent(bed)}/timeline`);
    _renderMoodViz('moodTrackViz', d, { forPatient: false, title: `${d.patient_name || ''}（${bed} 床）` });
  } catch (e) {
    box.innerHTML = `<div class="fx-hint">無法載入：${_esc(e.message)}</div>`;
  }
}

// ════════════════════════════════════════════════════════
// 醫師登入：選擇主治醫師或住院醫師（兩者看到的分流層級不同）
// ════════════════════════════════════════════════════════
function chooseDoctorAccount() {
  const m = _modal('doctorPick', '👨‍⚕️ 選擇醫師身分', '主治醫師處理 L1–L2，住院醫師處理 L3',
    'linear-gradient(135deg,#5b8dd9,#3a6dbf)', `
      <div class="fx-pick">
        <button data-id="doctor_004"><b>主治醫師</b><span>王主治醫師・骨科</span><em>🔴 L1 復甦急救・🟠 L2 危急</em></button>
        <button data-id="doctor_001"><b>住院醫師</b><span>林醫師・骨科</span><em>🟡 L3 緊急</em></button>
      </div>`, 420);
  m.querySelectorAll('.fx-pick button').forEach((b) => (b.onclick = () => {
    m.remove();
    autoLogin(b.dataset.id, '123');
  }));
}

// ════════════════════════════════════════════════════════
// 掛到既有畫面
// ════════════════════════════════════════════════════════
document.getElementById('btnAnyView')?.addEventListener('click', _visionEnter);
document.querySelectorAll('#screen-anyview [data-back]').forEach((b) => b.addEventListener('click', _visionLeave));

if (typeof openDoctorReply === 'function') {
  const _origOpenDoctorReply = openDoctorReply;
  // eslint-disable-next-line no-global-assign
  openDoctorReply = async function (bed, ...rest) {
    try {
      return await _origOpenDoctorReply.call(this, bed, ...rest);
    } finally {
      renderMoodTracking(bed);
    }
  };
}
