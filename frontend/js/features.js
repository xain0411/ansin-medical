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
    body.innerHTML = `<canvas id="patientMoodCanvas" height="200"></canvas><div id="patientMoodStats"></div>`;
    const d = await _get(`/api/mood/${pid}/timeline`);
    _drawMoodChart('patientMoodCanvas', d, '_patientMoodChart');
    document.getElementById('patientMoodStats').innerHTML = _moodStatsHtml(d, true);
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

function _moodStatsHtml(d, forPatient) {
  const parts = [];
  if (d.gad7_latest) {
    const g = d.gad7_latest;
    const flag = !forPatient && g.needs_followup ? '・<span style="color:#c62828;font-weight:800">≥10 分，建議進一步評估</span>' : '';
    parts.push(`<div class="fx-stat"><b>最近一次 GAD-7</b>${g.score}/21（${g.band}）${flag}</div>`);
  }
  const e = d.vision_effect;
  if (e) {
    const sign = e.avg_change > 0 ? '+' : '';
    parts.push(`<div class="fx-stat"><b>任意視界前後心情（1-5）</b>
      ${e.sessions} 次平均 ${e.avg_before} → ${e.avg_after}（${sign}${e.avg_change}），${e.improved} 次變好</div>`);
  }
  if (!forPatient) parts.push(`<div class="fx-stat"><b>語音情緒分析</b>${d.voice_consent ? '病患已同意' : '病患未同意'}</div>`);
  return parts.join('') || '<div class="fx-hint">尚無紀錄。病患可在首頁「心情紀錄」填寫 GAD-7 問卷。</div>';
}

function _drawMoodChart(canvasId, d, holder) {
  const canvas = document.getElementById(canvasId);
  if (!canvas || typeof Chart === 'undefined') return;
  window[holder]?.destroy?.();
  const t = (x) => new Date(x).getTime();
  const pts = (arr, y) => arr.map((r) => ({ x: t(r.at), y: y(r) }));
  const views = d.vision_views.filter((v) => v.after);
  const xs = [...d.gad7, ...d.moods, ...views].map((r) => t(r.at));
  // 沒有任何資料時不畫空白座標軸（時間軸會顯示成 1/1），改顯示提示文字
  let empty = canvas.parentElement.querySelector('.fx-chart-empty');
  if (!xs.length) {
    canvas.style.display = 'none';
    if (!empty) {
      empty = document.createElement('div');
      empty.className = 'fx-hint fx-chart-empty';
      empty.style.cssText = 'padding:28px 8px;text-align:center';
      empty.textContent = '尚無心情紀錄（填寫 GAD-7、留言或看完任意視界後會出現）';
      canvas.after(empty);
    }
    return;
  }
  canvas.style.display = '';
  empty?.remove();
  const sameDay = xs.length && (Math.max(...xs) - Math.min(...xs)) < 36 * 3600 * 1000;
  const fmtX = (v) => sameDay
    ? new Date(v).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false })
    : new Date(v).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric' });
  window[holder] = new Chart(canvas, {
    data: {
      datasets: [
        { type: 'line', label: 'GAD-7 焦慮（0-21）', yAxisID: 'h', data: pts(d.gad7, (r) => r.score),
          borderColor: '#e53935', backgroundColor: '#e53935', tension: 0.3 },
        { type: 'scatter', label: '留言/語音心情（0-100）', yAxisID: 'm',
          data: pts(d.moods, (r) => r.score), backgroundColor: '#38b27a',
          pointStyle: d.moods.map((r) => (r.source === 'voice' ? 'triangle' : 'circle')), pointRadius: 5 },
        // 實心菱形：'star' 只畫線條不填色，會變成看不見的淡灰色；clip:false 讓 0 與 100 分的點不被邊緣切掉
        { type: 'scatter', label: '看完任意視界（1-5 → 0-100）', yAxisID: 'm',
          data: views.map((v) => ({ x: t(v.at), y: (v.after - 1) * 25, before: v.before, after: v.after })),
          backgroundColor: '#8e7cc3', borderColor: '#5e4b9c', borderWidth: 1.5,
          pointStyle: 'rectRot', pointRadius: 7, pointHoverRadius: 9, clip: false },
      ],
    },
    options: {
      responsive: true,
      plugins: { legend: { labels: { boxWidth: 10, font: { size: 10 } } },
                 tooltip: { callbacks: {
                   title: (it) => new Date(it[0].parsed.x).toLocaleString('zh-TW'),
                   label: (it) => {
                     const r = it.raw;
                     if (r.after == null) return `${it.dataset.label}：${it.parsed.y}`;
                     return `看完任意視界：${r.before != null ? r.before + ' → ' : ''}${r.after}（1-5）`;
                   } } } },
      layout: { padding: { top: 8, bottom: 4 } },
      scales: {
        x: { type: 'linear', ticks: { maxTicksLimit: 6, font: { size: 9 },
             callback: fmtX } },
        h: { position: 'left', min: 0, max: 21, title: { display: true, text: 'GAD-7' } },
        m: { position: 'right', min: 0, max: 100, grid: { drawOnChartArea: false },
             title: { display: true, text: '心情' } },
      },
    },
  });
}

// 醫師端「長期心理追蹤」卡片（掛在病患回覆頁左欄）
async function renderMoodTracking(bed) {
  const card = document.getElementById('moodTrackCard');
  if (!card) return;
  card.querySelector('#moodTrackStats').innerHTML = '<div class="fx-hint">載入中…</div>';
  try {
    const d = await _get(`/api/mood/by-bed/${encodeURIComponent(bed)}/timeline`);
    _drawMoodChart('moodTrackCanvas', d, '_doctorMoodChart');
    card.querySelector('#moodTrackStats').innerHTML = _moodStatsHtml(d, false);
  } catch (e) {
    card.querySelector('#moodTrackStats').innerHTML = `<div class="fx-hint">無法載入：${_esc(e.message)}</div>`;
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
