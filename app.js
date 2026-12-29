'use strict';
/* 紫微斗數與八字命理分析系統 — 前端（v2.2 網頁版）。
 * 與 v2.0.0 本機版的差異（其餘逐字相同）：
 * 1. 運算位置：排盤由打包進頁面的同一套引擎（engine.bundle.js）
 *    於此裝置運算，經 client-api.js 的裝置端適配層回應 /api/* 呼叫；
 *    前端仍只負責呈現與互動，不另行計算任何命理結果。
 * 2. 匯入前預覽：命盤庫與單盤 JSON 匯入於寫入前先顯示預覽摘要並經
 *    使用者確認（v2.1 新增，見 importPreviewSummary 與兩處匯入處理）。
 * 3. v2.2 新增：AI 完整解讀資料包按鈕（裝置端組裝、姓名預設隱藏）、
 *    頁尾製作署名與「關於本系統」彈出視窗。 */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  settingsMeta: [],
  settings: {},          // 流派設定（localStorage 持久化）
  chart: null,           // 目前命盤（buildChart 輸出）
  flying: null,          // 目前飛星推導
  showFlying: true,
  selectedPalace: null,  // 宮位 index
  editingId: null,       // 命盤庫編輯中的紀錄 id
};
const LS_SETTINGS = 'ziwei-bazi-settings-v1';

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `請求失敗（${res.status}）`);
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

/* v2.1 新增：匯入前預覽摘要（筆數與逐筆姓名／出生日期），供使用者確認後才寫入。
 * 內容驗證仍由命盤庫 importAll 全數預驗（任一筆不合法整批拒絕、不部分寫入）。 */
function importPreviewSummary(payload) {
  const records = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.profiles) ? payload.profiles : null);
  if (!records) return null;
  const lines = records.slice(0, 10).map((r, i) => {
    const p = (r && r.profile) || {};
    const name = (r && r.name) || p.name || '未命名命盤';
    const date = [p.year, p.month, p.day].every((v) => Number.isInteger(v)) ? `${p.year}/${p.month}/${p.day}` : '日期不完整';
    return `${i + 1}. ${name}（${date}）`;
  });
  if (records.length > 10) lines.push(`…等共 ${records.length} 筆`);
  return `即將匯入 ${records.length} 筆命盤紀錄：\n${lines.join('\n')}\n\n確認寫入命盤庫？（同 ID 視為更新）`;
}

/* ── 分頁切換 ─────────────────────────────── */
$$('.tab').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
function switchView(name) {
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  if (name === 'library') loadLibrary();
  if (name === 'synastry') loadSynastrySelectors();
}

/* ── 表單 ─────────────────────────────────── */
function readForm() {
  const calendarType = document.querySelector('input[name="calendarType"]:checked').value;
  const timeUnknown = $('#f-time-unknown').checked;
  const profile = {
    name: $('#f-name').value.trim() || undefined,
    gender: document.querySelector('input[name="gender"]:checked').value,
    calendarType,
    year: Number($('#f-year').value),
    month: Number($('#f-month').value),
    day: Number($('#f-day').value),
    isLeapMonth: calendarType === 'lunar' ? $('#f-leap').checked : false,
    timeUnknown,
    hour: timeUnknown ? undefined : Number($('#f-hour').value),
    minute: timeUnknown ? undefined : Number($('#f-minute').value || 0),
  };
  return profile;
}
/**
 * 把流派設定的三個進階值（真太陽時／經度／輸入時區）同步到排盤表單欄位。
 * v0.6：表單欄位初值一律來自流派設定（未設定者用引擎預設），避免表單
 * 靜默以 HTML 預設值覆寫使用者已存的設定（阿徹 v0.5 驗收重現：
 * 設定 540／真太陽時／經度 135 被表單預設改成 480／false）。
 * 使用者直接在表單修改這三欄，只影響該次排盤（單次覆寫），不回寫流派設定。
 */
function syncAdvancedFromSettings() {
  const metaDefault = (key) => {
    const m = state.settingsMeta.find((x) => x.key === key);
    return m ? m.defaultValue : undefined;
  };
  const pick = (key) => (state.settings[key] !== undefined ? state.settings[key] : metaDefault(key));
  $('#f-tst').checked = !!pick('useTrueSolarTime');
  const lon = pick('birthLongitude');
  $('#f-lon').value = lon === null || lon === undefined ? '' : lon;
  const tz = pick('inputTimezoneOffsetMinutes');
  $('#f-tz').value = tz === null || tz === undefined ? 480 : tz;
}
/** 本次排盤的有效設定：流派設定為底；表單進階欄位（已由設定同步初值）經使用者修改者為單次覆寫。 */
function effectiveSettings() {
  const s = { ...state.settings };
  s.inputTimezoneOffsetMinutes = Number($('#f-tz').value || 480);
  if ($('#f-tst').checked) {
    s.useTrueSolarTime = true;
    const lon = $('#f-lon').value;
    s.birthLongitude = lon === '' ? null : Number(lon);
  } else {
    s.useTrueSolarTime = false;
  }
  return s;
}
function fillForm(profile, settings) {
  if (profile) {
    $('#f-name').value = profile.name || '';
    document.querySelector(`input[name="gender"][value="${profile.gender}"]`).checked = true;
    document.querySelector(`input[name="calendarType"][value="${profile.calendarType || 'solar'}"]`).checked = true;
    $('#f-year').value = profile.year; $('#f-month').value = profile.month; $('#f-day').value = profile.day;
    $('#f-leap').checked = !!profile.isLeapMonth;
    $('#f-time-unknown').checked = !!profile.timeUnknown;
    $('#f-hour').value = profile.hour ?? 12; $('#f-minute').value = profile.minute ?? 0;
    syncFormVisibility();
  }
  if (settings) {
    $('#f-tst').checked = !!settings.useTrueSolarTime;
    $('#f-lon').value = settings.birthLongitude ?? '';
    $('#f-tz').value = settings.inputTimezoneOffsetMinutes ?? 480;
  }
}
function syncFormVisibility() {
  const lunar = document.querySelector('input[name="calendarType"]:checked').value === 'lunar';
  $('#leap-wrap').hidden = !lunar;
  $('#time-row').style.opacity = $('#f-time-unknown').checked ? '.45' : '1';
}
$$('input[name="calendarType"]').forEach((r) => r.addEventListener('change', syncFormVisibility));
$('#f-time-unknown').addEventListener('change', syncFormVisibility);

/* ── 排盤 ─────────────────────────────────── */
$('#profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await runChart();
});
async function runChart() {
  const errBox = $('#form-error');
  errBox.hidden = true;
  try {
    const profile = readForm();
    const settings = effectiveSettings();
    const chart = await post('/api/chart', { profile, settings });
    state.chart = chart;
    state.selectedPalace = null;
    state.flying = null;
    renderChart(chart);
    if (state.showFlying) await loadFlying(profile, settings);
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
}
async function loadFlying(profile, settings) {
  try {
    const data = await post('/api/flying', { profile, settings });
    state.flying = data.flyingStars;
    if (state.chart) { renderBoard(state.chart); renderFlyingState(); }
  } catch (e) {
    state.flying = null; // 飛星失敗不影響主盤面呈現
  }
}

function settingLabel(key, value) {
  const meta = state.settingsMeta.find((m) => m.key === key);
  if (!meta) return `${key}=${value}`;
  if (meta.type === 'enum') {
    const opt = (meta.options || []).find((o) => o.value === value);
    return `${meta.label}：${opt ? opt.label : value}`;
  }
  if (meta.type === 'boolean') return `${meta.label}：${value ? '開' : '關'}`;
  return `${meta.label}：${value}`;
}

function renderChart(chart) {
  const z = chart.ziwei, b = chart.bazi, cal = chart.calendar;
  const soul = z.palaces.find((p) => p.isSoulPalace);
  const html = `
  <div class="card summary">
    <div class="grid">
      <div class="kv"><div class="k">國曆（排盤基準）</div><div class="v">${cal.solar.year}-${cal.solar.month}-${cal.solar.day} ${String(cal.solar.hour).padStart(2, '0')}:${String(cal.solar.minute).padStart(2, '0')}</div></div>
      <div class="kv"><div class="k">農曆</div><div class="v">${esc(z.lunarDate)}</div></div>
      <div class="kv"><div class="k">四柱</div><div class="v">${esc(z.chineseDate)}</div></div>
      <div class="kv"><div class="k">時辰</div><div class="v">${esc(z.time)}（${esc(z.timeRange)}）</div></div>
      <div class="kv"><div class="k">命主／身主</div><div class="v">${esc(z.soulStar)}／${esc(z.bodyStar)}</div></div>
      <div class="kv"><div class="k">五行局</div><div class="v">${esc(z.fiveElementsClass)}</div></div>
      <div class="kv"><div class="k">命宮</div><div class="v">${esc(z.soulPalaceBranch)}宮${soul && soul.majorStars.length ? '（' + soul.majorStars.map((s) => esc(s.name)).join('、') + '）' : '（空宮）'}</div></div>
      <div class="kv"><div class="k">日主</div><div class="v">${esc(b.dayMaster.gan)}${esc(b.dayMaster.wuxing)}（${esc(b.dayMaster.yinYang)}）</div></div>
    </div>
    ${chart.warnings.length ? `<ul class="warnings">${chart.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    <div>
      <div class="hint">採用設定快照（同輸入＋同設定＝同命盤）</div>
      <div class="chips">${Object.entries(chart.settingsSnapshot).map(([k, v]) => `<span class="chip">${esc(settingLabel(k, v))}</span>`).join('')}</div>
    </div>
  </div>
  <div class="board-tools">
    <label class="inline"><input type="checkbox" id="toggle-flying" ${state.showFlying ? 'checked' : ''}> 顯示飛星（宮干四化飛入／自化）</label>
    <span class="legend">
      <span><span class="sw" style="background:var(--lu)"></span>化祿</span>
      <span><span class="sw" style="background:var(--quan)"></span>化權</span>
      <span><span class="sw" style="background:var(--ke)"></span>化科</span>
      <span><span class="sw" style="background:var(--ji)"></span>化忌</span>
      <span>點宮位看詳情與飛化去向；點星曜看名詞說明。星名後「自化X」紅字＋紅虛線框＝宮干自化（與星曜的生年四化徽章不同）。</span>
    </span>
  </div>
  <div class="board-wrap" id="board-wrap">
    <div class="board" id="board"></div>
    <svg id="fly-svg"></svg>
  </div>
  <div id="palace-detail"></div>
  <h3 class="section-title">八字四柱</h3>
  <div id="bazi-box"></div>`;
  $('#chart-results').innerHTML = html;
  renderBoard(chart);
  renderBazi(chart);
  $('#toggle-flying').addEventListener('change', async (e) => {
    state.showFlying = e.target.checked;
    if (state.showFlying && !state.flying && state.chart) {
      await loadFlying(readForm(), effectiveSettings());
    } else if (state.chart) {
      renderBoard(state.chart);
      renderFlyingState();
    }
  });
}

/* ── 紫微盤面 ─────────────────────────────── */
const BOARD_POS = { '巳': [1, 1], '午': [1, 2], '未': [1, 3], '申': [1, 4], '辰': [2, 1], '酉': [2, 4], '卯': [3, 1], '戌': [3, 4], '寅': [4, 1], '丑': [4, 2], '子': [4, 3], '亥': [4, 4] };
const MUT_CLASS = { '祿': '祿', '權': '權', '科': '科', '忌': '忌' };

function starHtml(s, cls, selfMutagens) {
  // 自化是「宮干四化」：本宮宮干使某星化入本宮，與星曜的「生年四化」
  // 是兩回事，比對只能以星名為準。v0.5 誤拿生年四化種類比對自化種類，
  // 導致自化標記幾乎永遠不亮（阿徹驗收重現）。
  const selfEntry = selfMutagens ? selfMutagens.find((x) => x.star === s.name) : null;
  return `<span class="star ${selfEntry ? 'self-mut' : ''}" data-star="${esc(s.name)}" title="${selfEntry ? `宮干自化${esc(selfEntry.mutagen)}` : ''}">${esc(s.name)}${s.brightness ? `<span class="bright">${esc(s.brightness)}</span>` : ''}${s.mutagen ? `<span class="mut ${MUT_CLASS[s.mutagen]}">${esc(s.mutagen)}</span>` : ''}${selfEntry ? `<span class="self-tag">自化${esc(selfEntry.mutagen)}</span>` : ''}</span>`;
}

function renderBoard(chart) {
  const z = chart.ziwei;
  const board = $('#board');
  const selfMap = new Map();
  if (state.flying) for (const p of state.flying.palaces) selfMap.set(p.index, p.selfMutagens);
  let cells = '';
  for (const p of z.palaces) {
    const [row, col] = BOARD_POS[p.earthlyBranch];
    const selfs = state.showFlying ? (selfMap.get(p.index) || []) : [];
    cells += `
    <div class="palace ${state.selectedPalace === p.index ? 'selected' : ''}" data-idx="${p.index}" style="grid-row:${row};grid-column:${col}">
      <div class="badges">${p.isSoulPalace ? '<span class="bdg soul">命</span>' : ''}${p.isBodyPalace ? '<span class="bdg body">身</span>' : ''}</div>
      <div class="p-head"><span class="p-name">${esc(p.name)}</span><span class="p-gz">${esc(p.heavenlyStem)}${esc(p.earthlyBranch)}</span></div>
      <div class="major">${p.majorStars.map((s) => starHtml(s, 'major', selfs)).join('') || '<span class="hint">空宮</span>'}</div>
      <div class="minor">${p.minorStars.map((s) => starHtml(s, 'minor', selfs)).join('')}</div>
      <div class="adj">${p.adjectiveStars.map((s) => esc(s.name)).join(' ')}</div>
      <div class="p-foot"><span>${esc(p.changsheng12)}</span><span>大限 ${p.decadal.range[0]}–${p.decadal.range[1]}</span></div>
    </div>`;
  }
  const c = chart.calendar;
  cells += `
  <div class="center-cell">
    <div class="big">${esc(chart.profile.name || '命盤')}</div>
    <div class="small">${chart.profile.gender === 'male' ? '男' : '女'}命・${esc(z.fiveElementsClass)}</div>
    <div class="small">國曆 ${c.solar.year}-${c.solar.month}-${c.solar.day} ${esc(z.time)}</div>
    <div class="small">農曆 ${esc(z.lunarDate)}</div>
    <div class="small">命主 ${esc(z.soulStar)}・身主 ${esc(z.bodyStar)}</div>
    <div class="small">生年四化：${z.birthMutagens.map((m) => `${esc(m.star)}化${esc(m.mutagen)}（${esc(m.palace)}）`).join('、') || '無'}</div>
  </div>`;
  board.innerHTML = cells;
  board.querySelectorAll('.palace').forEach((el) => {
    el.addEventListener('click', (e) => {
      const starEl = e.target.closest('.star');
      const idx = Number(el.dataset.idx);
      if (starEl) { showStarInfo(starEl.dataset.star, idx); return; }
      state.selectedPalace = state.selectedPalace === idx ? null : idx;
      renderBoard(state.chart);
      renderPalaceDetail();
      renderFlyingState();
    });
  });
  renderPalaceDetail();
}

function palaceStarList(p, selfMutagens) {
  const item = (s) => {
    const selfEntry = selfMutagens ? selfMutagens.find((x) => x.star === s.name) : null;
    return `<li><b>${esc(s.name)}</b>${s.brightness ? `（${esc(s.brightness)}）` : ''}${s.mutagen ? ` 生年化${esc(s.mutagen)}` : ''}${selfEntry ? ` <span class="self-tag">宮干自化${esc(selfEntry.mutagen)}</span>` : ''} — ${esc((window.GLOSSARY.stars[s.name] || window.GLOSSARY.fallbackStar))}</li>`;
  };
  return `
    ${p.majorStars.length ? `<h4>主星</h4><ul>${p.majorStars.map(item).join('')}</ul>` : '<h4>主星</h4><p class="hint">空宮（借對宮主星參看，屬解讀層，第三階段）</p>'}
    ${p.minorStars.length ? `<h4>輔星／煞星</h4><ul>${p.minorStars.map(item).join('')}</ul>` : ''}
    ${p.adjectiveStars.length ? `<h4>雜曜</h4><p>${p.adjectiveStars.map((s) => esc(s.name)).join('、')}</p>` : ''}`;
}

function renderPalaceDetail() {
  const box = $('#palace-detail');
  if (!box || !state.chart) return;
  const idx = state.selectedPalace;
  if (idx === null || idx === undefined) { box.innerHTML = ''; return; }
  const p = state.chart.ziwei.palaces[idx];
  const fly = state.flying ? state.flying.palaces[idx] : null;
  box.innerHTML = `
  <div class="card detail">
    <h3>${esc(p.name)}宮（${esc(p.heavenlyStem)}${esc(p.earthlyBranch)}）${p.isSoulPalace ? '・命宮' : ''}${p.isBodyPalace ? '・身宮' : ''}</h3>
    <p class="hint">${esc(window.GLOSSARY.palaces[p.name] || '')} ${esc(window.GLOSSARY.brightness)}</p>
    <div class="cols">
      <div class="box">${palaceStarList(p, fly ? fly.selfMutagens : null)}</div>
      <div class="box">
        <h4>宮位資訊</h4>
        <ul>
          <li>大限：${p.decadal.range[0]}–${p.decadal.range[1]} 歲（${esc(p.decadal.heavenlyStem)}${esc(p.decadal.earthlyBranch)}）</li>
          <li>小限年齡：${p.ages.join('、')}</li>
          <li>長生十二神：${esc(p.changsheng12)}；博士十二神：${esc(p.boshi12)}</li>
          <li>將前十二神：${esc(p.jiangqian12)}；歲前十二神：${esc(p.suiqian12)}</li>
        </ul>
      </div>
      ${fly ? `<div class="box">
        <h4>宮干四化飛星（${esc(p.heavenlyStem)}干）</h4>
        <ul>${fly.flies.map((f) => `<li>${esc(f.star)}化${esc(f.mutagen)} → ${f.self ? `<b>自化</b>（留本宮）` : `飛入<b>${esc(f.toPalace)}宮</b>（${esc(f.toBranch)}）`}</li>`).join('')}</ul>
        ${fly.incoming.length ? `<h4>飛入本宮</h4><ul>${fly.incoming.map((f) => `<li>${esc(f.fromPalace)}宮 ${esc(f.star)}化${esc(f.mutagen)} 飛入</li>`).join('')}</ul>` : ''}
        <p class="hint">飛星僅呈現宮干四化的去向資料，吉凶解讀屬第三階段。</p>
      </div>` : ''}
    </div>
  </div>`;
}

function showStarInfo(starName, palaceIdx) {
  state.selectedPalace = palaceIdx;
  renderBoard(state.chart);
  const p = state.chart.ziwei.palaces[palaceIdx];
  const star = [...p.majorStars, ...p.minorStars, ...p.adjectiveStars].find((s) => s.name === starName);
  const box = $('#palace-detail');
  box.innerHTML = `
  <div class="card detail">
    <h3>${esc(starName)}${star && star.brightness ? `（亮度：${esc(star.brightness)}）` : ''}${star && star.mutagen ? `・生年化${esc(star.mutagen)}` : ''}</h3>
    <p>${esc(window.GLOSSARY.stars[starName] || window.GLOSSARY.fallbackStar)}</p>
    ${star && star.mutagen ? `<p>${esc(window.GLOSSARY.mutagens[star.mutagen] || '')}</p>` : ''}
    <p class="hint">所在宮位：${esc(p.name)}宮。名詞說明為傳統文化參考，個別命盤解讀屬第三階段。</p>
  </div>`;
  renderFlyingState();
}

/* ── 飛星連線 ─────────────────────────────── */
const MUT_COLOR = { '祿': '#1e7d32', '權': '#c62828', '科': '#1f5fa8', '忌': '#555' };
function renderFlyingState() {
  const svg = $('#fly-svg');
  if (!svg) return;
  $$('#board .palace').forEach((el) => el.classList.remove('fly-target'));
  if (!state.showFlying || !state.flying || state.selectedPalace === null || state.selectedPalace === undefined) {
    svg.innerHTML = '';
    return;
  }
  const wrap = $('#board-wrap');
  const wrapRect = wrap.getBoundingClientRect();
  const centerOf = (idx) => {
    const el = $(`#board .palace[data-idx="${idx}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left - wrapRect.left + r.width / 2, y: r.top - wrapRect.top + r.height / 2 };
  };
  const from = centerOf(state.selectedPalace);
  if (!from) { svg.innerHTML = ''; return; }
  const fly = state.flying.palaces[state.selectedPalace];
  let lines = '';
  for (const f of fly.flies) {
    if (f.self) continue;
    const to = centerOf(f.toIndex);
    if (!to) continue;
    const target = $(`#board .palace[data-idx="${f.toIndex}"]`);
    if (target) target.classList.add('fly-target');
    const color = MUT_COLOR[f.mutagen];
    lines += `<line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="${color}" stroke-width="2.2" stroke-opacity=".75" marker-end="url(#arr)"/>
      <circle cx="${to.x}" cy="${to.y}" r="4" fill="${color}"/>`;
  }
  svg.setAttribute('viewBox', `0 0 ${wrapRect.width} ${wrapRect.height}`);
  svg.innerHTML = `<defs><marker id="arr" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L8,3 L0,6 Z" fill="#888"/></marker></defs>
    <circle cx="${from.x}" cy="${from.y}" r="5" fill="#8c2f1b"/>${lines}`;
}
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderFlyingState(), 150);
});

/* ── 八字 ─────────────────────────────────── */
function renderBazi(chart) {
  const b = chart.bazi;
  const order = [['year', '年柱'], ['month', '月柱'], ['day', '日柱'], ['time', '時柱']];
  const row = (label, fn) => `<tr><td class="rowh">${label}</td>${order.map(([k]) => `<td>${fn(b.pillars[k])}</td>`).join('')}</tr>`;
  const wx = (obj) => Object.entries(obj).map(([k, v]) => `${k}${v}`).join(' ');
  $('#bazi-box').innerHTML = `
  <div class="tbl-scroll"><table class="grid">
    <tr><th></th>${order.map(([, l]) => `<th>${l}</th>`).join('')}</tr>
    ${row('干支', (p) => `<span class="gz-big">${esc(p.ganZhi)}</span>`)}
    ${row('天干十神', (p) => esc(p.shiShenGan))}
    ${row('藏干', (p) => p.hideGan.map((g, i) => `${esc(g)}（${esc(p.shiShenZhi[i] || '')}）`).join('<br>'))}
    ${row('納音', (p) => esc(p.naYin))}
    ${row('地勢', (p) => esc(p.diShi))}
  </table></div>
  <div class="chips" style="margin-top:10px">
    <span class="chip">日主：${esc(b.dayMaster.gan)}${esc(b.dayMaster.wuxing)}（${esc(b.dayMaster.yinYang)}）</span>
    <span class="chip">命宮：${esc(b.mingGong)}</span><span class="chip">身宮：${esc(b.shenGong)}</span>
    <span class="chip">胎元：${esc(b.taiYuan)}</span><span class="chip">胎息：${esc(b.taiXi)}</span>
    <span class="chip">五行（天干＋地支本氣）：${esc(wx(b.wuxing.stemAndBranchMainQi))}</span>
    <span class="chip">五行（含全部藏干）：${esc(wx(b.wuxing.stemAndAllHideGan))}</span>
  </div>
  ${b.relations && (b.relations.stems.length || b.relations.branches.length) ? `<p style="margin:10px 0 4px"><b>刑沖合害</b></p><div class="tag-list">${[...b.relations.stems, ...b.relations.branches].map((r) => `<span class="chip">${esc(r.type)}：${esc(r.pair)}</span>`).join('')}</div>` : ''}
  ${b.shenSha && b.shenSha.list.length ? `<p style="margin:10px 0 4px"><b>神煞</b></p><div class="tag-list">${b.shenSha.list.map((s) => `<span class="chip">${esc(s.name)}（${esc(s.at)}）</span>`).join('')}</div>` : ''}
  <p style="margin:12px 0 4px"><b>大運</b>（${esc(b.luck.direction)}，起運 ${esc(b.luck.startSolarDate)}）</p>
  <div class="tbl-scroll"><table class="grid"><tr><th>大運</th><th>年齡</th><th>年份</th></tr>
    ${b.luck.daYun.map((d) => `<tr><td><b>${esc(d.ganZhi)}</b></td><td>${d.startAge}–${d.endAge} 歲</td><td>${d.startYear}–${d.endYear}</td></tr>`).join('')}
  </table></div>
  <p class="hint">${esc(b.pattern.note)} ${esc(b.strength.note)}</p>`;
}

/* ── 命盤庫 ───────────────────────────────── */
/**
 * 新增／編輯模式明確分離（v0.6）：editingId 存在＝編輯模式，儲存只更新
 * 該筆；要存成另一筆必須按「另存為新紀錄」。v0.5 無模式標示，載入 A 後
 * 改填 B 的資料按儲存會靜默覆寫 A（阿徹驗收重現）。
 */
function updateSaveModeUI() {
  const editing = !!state.editingId;
  const note = $('#edit-mode-note');
  if (note) {
    note.hidden = !editing;
    if (editing) note.textContent = '目前為「編輯模式」：儲存將更新命盤庫中剛載入的那一筆。若這是另一人的命盤，請按「另存為新紀錄」，不要直接儲存。';
  }
  const asNew = $('#btn-save-as-new');
  if (asNew) asNew.hidden = !editing;
  const cancel = $('#btn-cancel-edit');
  if (cancel) cancel.hidden = !editing;
  const save = $('#btn-save-profile');
  if (save) save.textContent = editing ? '更新目前紀錄' : '儲存到命盤庫';
}
$('#btn-save-profile').addEventListener('click', async () => {
  const errBox = $('#form-error');
  errBox.hidden = true;
  try {
    const payload = { name: $('#f-name').value.trim() || undefined, profile: readForm(), settings: effectiveSettings() };
    if (state.editingId) {
      await api(`/api/profiles/${encodeURIComponent(state.editingId)}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      const data = await post('/api/profiles', payload);
      state.editingId = data.profile.id;
      updateSaveModeUI();
    }
    switchView('library');
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
});
$('#btn-save-as-new').addEventListener('click', async () => {
  const errBox = $('#form-error');
  errBox.hidden = true;
  try {
    const payload = { name: $('#f-name').value.trim() || undefined, profile: readForm(), settings: effectiveSettings() };
    const data = await post('/api/profiles', payload);
    state.editingId = data.profile.id;
    updateSaveModeUI();
    switchView('library');
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
});
$('#btn-cancel-edit').addEventListener('click', () => {
  state.editingId = null;
  updateSaveModeUI();
});

function birthSummary(r) {
  const p = r.profile;
  const date = `${p.calendarType === 'lunar' ? '農曆' : '國曆'} ${p.year}-${p.month}-${p.day}${p.isLeapMonth ? '（閏月）' : ''}`;
  const time = p.timeUnknown ? '時辰不明' : `${String(p.hour ?? 12).padStart(2, '0')}:${String(p.minute ?? 0).padStart(2, '0')}`;
  return `${date} ${time}・${p.gender === 'male' ? '男' : '女'}`;
}

async function loadLibrary() {
  const box = $('#library-list');
  const errBox = $('#library-error');
  errBox.hidden = true;
  try {
    const data = await api('/api/profiles');
    if (!data.profiles.length) { box.innerHTML = '<p class="hint">尚無紀錄。在排盤頁填好資料後按「儲存到命盤庫」。</p>'; return; }
    box.innerHTML = data.profiles.map((r) => `
      <div class="lib-item">
        <div><b>${esc(r.name)}</b><div class="meta">${esc(birthSummary(r))}${r.note ? '・' + esc(r.note) : ''}<br>更新：${esc(new Date(r.updatedAt).toLocaleString('zh-TW'))}</div></div>
        <div class="actions" style="margin:0">
          <button data-act="load" data-id="${esc(r.id)}">載入排盤</button>
          <button data-act="del" data-id="${esc(r.id)}">刪除</button>
        </div>
      </div>`).join('');
    box.querySelectorAll('button[data-act]').forEach((btn) => btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      if (btn.dataset.act === 'del') {
        if (!confirm('確定刪除這筆命盤紀錄？')) return;
        await api(`/api/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (state.editingId === id) { state.editingId = null; updateSaveModeUI(); }
        loadLibrary();
      } else {
        const data = await api(`/api/profiles/${encodeURIComponent(id)}`);
        const r = data.profile;
        state.editingId = id;
        updateSaveModeUI();
        state.settings = { ...r.settings };
        persistSettings();
        renderSettingsForm();
        fillForm(r.profile, r.settings);
        switchView('chart');
        await runChart();
      }
    }));
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
}

$('#btn-export').addEventListener('click', async () => {
  const data = await api('/api/profiles/export');
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'ziwei-bazi-profiles.json';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#file-import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const errBox = $('#library-error');
  errBox.hidden = true;
  try {
    const payload = JSON.parse(await file.text());
    const preview = importPreviewSummary(payload); // v2.1：匯入前預覽與確認
    if (preview && !window.confirm(preview)) { e.target.value = ''; return; }
    const result = await post('/api/profiles/import', payload);
    alert(`匯入完成：共 ${result.total} 筆（新增 ${result.created}、更新 ${result.updated}）`);
    loadLibrary();
  } catch (err) {
    errBox.textContent = `匯入失敗：${err.message}`;
    errBox.hidden = false;
  }
  e.target.value = '';
});

/* ── 時辰比較 ─────────────────────────────── */
$('#btn-hours').addEventListener('click', async () => {
  const errBox = $('#hours-error');
  errBox.hidden = true;
  try {
    const data = await post('/api/hours', { profile: readForm(), settings: effectiveSettings() });
    const rows = data.rows;
    $('#hours-result').innerHTML = `
    <div class="tbl-scroll"><table class="grid">
      <tr><th>時辰（校正後）</th><th>當地時間</th><th>校正後日期時間</th><th>八字日柱</th><th>八字時柱</th><th>紫微命宮</th><th>命宮主星</th><th>五行局</th></tr>
      ${rows.map((r, i) => `<tr class="clickable" data-hour="${r.hour}"><td><b>${esc(r.branch)}時</b><br><span class="hint">${esc(r.timeRange)}</span></td><td>${esc(r.localTime)}</td><td>${esc(r.calibrated.date)} ${esc(r.calibrated.time)}${r.dayShift ? '<br><span class="self-tag">跨日</span>' : ''}</td><td>${esc(r.baziDayPillar)}</td><td>${esc(r.baziTimePillar)}</td><td>${esc(r.soulPalaceBranch)}宮</td><td>${r.soulPalaceMajorStars.map(esc).join('、') || '空宮'}</td><td>${esc(r.fiveElementsClass)}</td></tr>`).join('')}
    </table></div>
    <p class="hint">${esc(data.note)}</p>`;
    $$('#hours-result tr.clickable').forEach((tr) => tr.addEventListener('click', async () => {
      $('#f-hour').value = tr.dataset.hour;
      $('#f-minute').value = 0;
      $('#f-time-unknown').checked = false;
      syncFormVisibility();
      switchView('chart');
      await runChart();
    }));
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
});

/* ── 流派設定 ─────────────────────────────── */
function persistSettings() { localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings)); }
function loadSettings() {
  try { state.settings = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch { state.settings = {}; }
}
function renderSettingsForm() {
  const box = $('#settings-form');
  const groups = [...new Set(state.settingsMeta.map((m) => m.group))];
  box.innerHTML = groups.map((g) => `
    <h3 class="group-title">${esc(g)}</h3>
    ${state.settingsMeta.filter((m) => m.group === g).map((m) => {
      const val = state.settings[m.key] !== undefined ? state.settings[m.key] : m.defaultValue;
      let control = '';
      if (m.type === 'enum') {
        control = `<select data-key="${m.key}">${m.options.map((o) => `<option value="${esc(o.value)}" ${o.value === val ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
      } else if (m.type === 'boolean') {
        control = `<label class="inline"><input type="checkbox" data-key="${m.key}" ${val ? 'checked' : ''}> 啟用</label>`;
      } else if (m.type === 'fixed') {
        control = `<input type="number" value="${esc(val)}" disabled title="本版固定">`;
      } else {
        control = `<input type="number" data-key="${m.key}" value="${val === null || val === undefined ? '' : esc(val)}" step="${m.type === 'longitude' ? '0.01' : '1'}">`;
      }
      return `<div class="setting-item">
        <div class="s-head"><span class="s-label">${esc(m.label)}</span>${control}</div>
        <div class="s-desc">${esc(m.description)}</div>
      </div>`;
    }).join('')}`).join('');
  box.querySelectorAll('select[data-key], input[data-key]').forEach((el) => {
    el.addEventListener('change', () => {
      const meta = state.settingsMeta.find((m) => m.key === el.dataset.key);
      if (el.type === 'checkbox') state.settings[el.dataset.key] = el.checked;
      else if (meta.type === 'enum') state.settings[el.dataset.key] = el.value;
      else state.settings[el.dataset.key] = el.value === '' ? null : Number(el.value);
    });
  });
  renderCurrentRules();
}
function renderCurrentRules() {
  $('#settings-current').innerHTML = state.settingsMeta.map((m) => {
    const val = state.settings[m.key] !== undefined ? state.settings[m.key] : m.defaultValue;
    return `<li>${esc(settingLabel(m.key, val))}</li>`;
  }).join('');
}
$('#btn-settings-apply').addEventListener('click', async () => {
  persistSettings();
  renderCurrentRules();
  syncAdvancedFromSettings();
  if (state.chart) await runChart();
  alert('設定已套用' + (state.chart ? '，命盤已依新設定重排' : ''));
});
$('#btn-settings-reset').addEventListener('click', () => {
  state.settings = {};
  persistSettings();
  renderSettingsForm();
  syncAdvancedFromSettings();
});

/* ── 解讀與運勢（第三階段） ───────────────────
 * 前端只呈現本機服務 /api/interpret 與 /api/fortune 的回傳，不在瀏覽器端重算。 */
function basisText(b) {
  if (!b) return '';
  const parts = [];
  if (b.palace) parts.push(`宮位：${b.palace}${b.branch ? `（${b.branch}宮）` : ''}`);
  if (b.stars && b.stars.length) parts.push(`星曜：${b.stars.join('、')}`);
  if (b.borrowedFrom) parts.push(`借對宮：${b.borrowedFrom}`);
  if (b.fromPalace) parts.push(`飛入來源：${b.fromPalace}`);
  if (b.mutagen) parts.push(`四化：${b.mutagen}`);
  if (b.shiShen) parts.push(`十神：${Array.isArray(b.shiShen) ? b.shiShen.join('／') : b.shiShen}`);
  if (b.positions && b.positions.length) parts.push(`位置：${b.positions.join('、')}`);
  if (b.dayMaster) parts.push(`日主：${b.dayMaster}`);
  if (b.name) parts.push(`${b.name}${b.at ? `（${b.at}）` : ''}`);
  return parts.join('；');
}
function readingItemHtml(it) {
  return `<div class="r-item">
    <div class="r-text">${esc(it.text)}</div>
    <div class="r-meta">依據：${esc(basisText(it.basis)) || '—'}｜規則：${esc(it.rule)}｜出處：${esc(it.source)}</div>
  </div>`;
}
function itemsBlock(title, items) {
  if (!items || !items.length) return '';
  return `<h4 class="r-sub">${esc(title)}（${items.length}）</h4>${items.map(readingItemHtml).join('')}`;
}
async function runInterpret() {
  const errBox = $('#reading-error');
  errBox.hidden = true;
  try {
    const profile = readForm();
    const settings = effectiveSettings();
    const data = await post('/api/interpret', { profile, settings });
    renderInterpretation(data.interpretation);
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
}
function renderInterpretation(r) {
  const j = r.judgement;
  const fav = j.favorable.favorable.map((f) => `${f.wuxing}（${f.role}）`).join('、');
  const unfav = j.favorable.unfavorable.map((f) => `${f.wuxing}（${f.role}）`).join('、');
  const comp = j.strength.components.map((c) => `<tr><td class="rowh">${esc(c.name)}</td><td>${c.score}</td><td style="text-align:left">${esc(c.basis)}</td></tr>`).join('');
  let html = `
    <div class="r-block">
      <h3>八字判斷層（強弱／格局／喜用）</h3>
      <p><strong>日主強弱：${esc(j.strength.verdict)}</strong>（扶抑量化評分 ${j.strength.total} 分）</p>
      <div class="tbl-scroll"><table class="grid"><tr><th>面向</th><th>分數</th><th>依據</th></tr>${comp}</table></div>
      <p class="hint">${esc(j.strength.method)}<br>${esc(j.strength.uncertainty)}${j.strength.extremeNote ? `<br>${esc(j.strength.extremeNote)}` : ''}</p>
      <p><strong>格局：${esc(j.pattern.name)}</strong>——${esc(j.pattern.basis)}<br><span class="hint">${esc(j.pattern.uncertainty)}</span></p>
      <p><strong>喜用方向：</strong>${esc(fav) || '—'}${unfav ? `<br><strong>忌方向：</strong>${esc(unfav)}` : ''}<br><span class="hint">${esc(j.favorable.rationale)} ${esc(j.favorable.uncertainty)}</span></p>
    </div>`;
  html += r.cautions.map((c) => `<p class="hint">※ ${esc(c)}</p>`).join('');
  for (const t of r.topics) {
    html += `<div class="r-block"><h3>${esc(t.topic)}</h3>
      ${itemsBlock('紫微依據', t.ziwei)}
      ${itemsBlock('八字依據', t.bazi)}
      ${!t.ziwei.length && !t.bazi.length ? '<p class="hint">本主題無可引用的盤面依據，未產生解讀。</p>' : ''}
    </div>`;
  }
  if (r.extraZiweiItems && r.extraZiweiItems.length) {
    // 生年四化落在未歸入六主題的宮位（如疾厄）：API 有完整條目，前端須完整列出，不得遺漏
    html += `<div class="r-block"><h3>生年四化補列（未歸入六主題的宮位）</h3>${r.extraZiweiItems.map(readingItemHtml).join('')}</div>`;
  }
  const syn = r.synthesis.map((s) => `<tr>
    <td class="rowh">${esc(s.topic)}</td>
    <td>${esc(s.relation)}</td>
    <td style="text-align:left">紫微：${esc(s.ziwei.tag)}（${esc(s.ziwei.basis)}）<br>八字：${esc(s.bazi.tag)}（${esc(s.bazi.basis)}）<br><span class="hint">${esc(s.note)}</span></td>
  </tr>`).join('');
  html += `<div class="r-block"><h3>呼應／差異整理</h3>
    <div class="tbl-scroll"><table class="grid"><tr><th>主題</th><th>關係</th><th>兩側依據</th></tr>${syn}</table></div></div>`;
  if (r.shenShaNotes.length) {
    html += `<div class="r-block"><h3>神煞象意（文化參考）</h3>${r.shenShaNotes.map(readingItemHtml).join('')}</div>`;
  }
  html += `<p class="hint">${esc(r.aiQa.note)} ${esc(r.disclaimer || '')}</p>`;
  $('#reading-result').innerHTML = html;
}
/* birthday（生日）制下，iztro 於出生當日本身回傳虛歲 0 且無大限資料
 * （出生次日即正常）——阿徹 Stage 3 驗收非阻擋建議：於 UI 補說明文字，
 * 只加顯示、不改任何計算（Stage 4 順手完成）。 */
const BIRTHDAY_AGE0_NOTE = '說明：本盤採 birthday（生日）制計算虛歲，iztro 於出生當日本身回傳虛歲 0 且無大限資料（出生次日即正常），單日運勢與年度時間軸於出生當日皆同；此為引擎既有行為、非計算錯誤，本系統不將虛歲 0 改寫為 1。';
function scopeLine(s) {
  if (!s) return '—';
  const mut = s.mutagens.map((m) => `化${m.kind}${m.star}→${m.natalPalace || '?'}`).join('、');
  return `${s.heavenlyStem}${s.earthlyBranch}，落本命${s.natalPalace || '—'}宮${mut ? `；四化：${mut}` : ''}`;
}
async function runFortune(withTimeline) {
  const errBox = $('#fortune-error');
  errBox.hidden = true;
  try {
    const profile = readForm();
    const settings = effectiveSettings();
    const body = { profile, settings };
    if (withTimeline) {
      body.timeline = { fromYear: Number($('#f-tl-from').value), toYear: Number($('#f-tl-to').value) };
    } else {
      body.targetDate = $('#f-target-date').value;
      if (!body.targetDate) throw new Error('請先選擇目標日期');
    }
    const data = await post('/api/fortune', body);
    renderFortune(data);
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
}
function renderFortune(data) {
  let html = '';
  if (data.fortune) {
    const f = data.fortune;
    html += `<div class="r-block"><h3>${esc(f.targetDate)} 運勢</h3>
      <div class="tbl-scroll"><table class="grid">
        <tr><td class="rowh">大限</td><td style="text-align:left">${esc(scopeLine(f.ziwei.decadal))}${f.ziwei.decadal && f.ziwei.decadal.decadalRange ? `（${f.ziwei.decadal.decadalRange[0]}–${f.ziwei.decadal.decadalRange[1]} 歲）` : ''}</td></tr>
        <tr><td class="rowh">流年</td><td style="text-align:left">${esc(scopeLine(f.ziwei.yearly))}</td></tr>
        <tr><td class="rowh">小限</td><td style="text-align:left">${f.ziwei.age ? `虛歲 ${f.ziwei.age.nominalAge}，落本命${esc(f.ziwei.age.natalPalace || '—')}宮` : '—'}</td></tr>
        <tr><td class="rowh">流月</td><td style="text-align:left">${esc(scopeLine(f.ziwei.monthly))}</td></tr>
        <tr><td class="rowh">流日</td><td style="text-align:left">${esc(scopeLine(f.ziwei.daily))}</td></tr>
        <tr><td class="rowh">八字流年</td><td style="text-align:left">${esc(f.bazi.flowYear.ganZhi)}（天干${esc(f.bazi.flowYear.shiShenGan)}／地支本氣${esc(f.bazi.flowYear.shiShenZhiMain)}）${f.bazi.flowYear.relationsWithNatal.length ? '；與原局：' + f.bazi.flowYear.relationsWithNatal.map((x) => `${x.type} ${x.with}`).join('、') : ''}${f.bazi.dayun ? `；所屬大運 ${esc(f.bazi.dayun.ganZhi)}（${f.bazi.dayun.startYear}–${f.bazi.dayun.endYear}）` : ''}</td></tr>
      </table></div>
      ${f.ziwei.yearlyNotes.map((n) => `<div class="r-item"><div class="r-text">${esc(n.text)}</div><div class="r-meta">出處：${esc(n.source)}</div></div>`).join('')}
      ${f.cautions.map((c) => `<p class="hint">※ ${esc(c)}</p>`).join('')}
      ${(f.settingsSnapshot && f.settingsSnapshot.ziweiAgeDivide === 'birthday' && ((f.ziwei.age && f.ziwei.age.nominalAge === 0) || !f.ziwei.decadal)) ? `<p class="hint">※ ${esc(BIRTHDAY_AGE0_NOTE)}</p>` : ''}
    </div>`;
  }
  if (data.timeline) {
    const rows = data.timeline.years.map((y) => `<tr>
      <td class="rowh">${y.year}（虛歲 ${y.nominalAge}）</td>
      <td>${esc(y.targetDate)}</td>
      <td>${esc(y.bazi.ganZhi)}（${esc(y.bazi.shiShenGan)}）</td>
      <td>${y.bazi.dayun ? esc(y.bazi.dayun.ganZhi) : '—'}</td>
      <td>${esc(y.ziwei.yearlyPalace || '—')}</td>
      <td>${esc(y.ziwei.decadalPalace || '—')}</td>
      <td style="text-align:left">${y.ziwei.yearlyMutagens.map((m) => `化${m.kind}${esc(m.star)}→${esc(m.natalPalace || '?')}`).join('、')}</td>
    </tr>`).join('');
    html += `<div class="r-block"><h3>年度運勢時間軸（${data.timeline.fromYear}–${data.timeline.toYear}）</h3>
      <div class="tbl-scroll"><table class="grid"><tr><th>年份</th><th>取樣日</th><th>八字流年</th><th>大運</th><th>紫微流年宮</th><th>大限宮</th><th>流年四化落宮</th></tr>${rows}</table></div>
      <p class="hint">${esc(data.timeline.method)}</p>
      ${data.timeline.cautions.map((c) => `<p class="hint">※ ${esc(c)}</p>`).join('')}
      ${(data.timeline.settingsSnapshot && data.timeline.settingsSnapshot.ziweiAgeDivide === 'birthday' && data.timeline.years.some((y) => y.nominalAge === 0)) ? `<p class="hint">※ ${esc(BIRTHDAY_AGE0_NOTE)}</p>` : ''}
    </div>`;
  }
  $('#fortune-result').innerHTML = html;
}
$('#btn-interpret').addEventListener('click', runInterpret);
$('#btn-fortune').addEventListener('click', () => runFortune(false));
$('#btn-timeline').addEventListener('click', () => runFortune(true));

/* ── 合盤與匯出（第四階段） ───────────────────
 * 前端只呈現本機服務 /api/synastry、/api/family、/api/export 的回傳，
 * 不在瀏覽器端重算任何命理結果。合盤對象取自命盤庫紀錄（各自保存的
 * 出生資料＋流派設定）。 */
const synState = { records: [], lastSynastryBody: null };
async function loadSynastrySelectors() {
  try {
    const data = await api('/api/profiles');
    synState.records = data.profiles;
    const opts = data.profiles.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}（${esc(birthSummary(r))}）</option>`).join('');
    $('#syn-a').innerHTML = opts;
    $('#syn-b').innerHTML = opts;
    if (data.profiles.length > 1) $('#syn-b').selectedIndex = 1;
    $('#fam-list').innerHTML = data.profiles.length
      ? data.profiles.map((r) => `<label class="inline" style="display:block"><input type="checkbox" class="fam-check" value="${esc(r.id)}"> ${esc(r.name)}（${esc(birthSummary(r))}）</label>`).join('')
      : '<p class="hint">命盤庫尚無紀錄，請先在排盤頁儲存至少兩筆命盤。</p>';
  } catch (e) {
    $('#synastry-error').textContent = e.message;
    $('#synastry-error').hidden = false;
  }
}
function recordById(id) { return synState.records.find((r) => r.id === id); }
function synBasisText(b) {
  if (!b) return '';
  const wxT = (obj) => ['木', '火', '土', '金', '水'].map((w) => `${w}${obj[w] ?? 0}`).join(' ');
  const parts = [];
  if (b.direction) parts.push(`方向：${b.direction}`);
  if (b.palace) parts.push(`宮位：${b.palace}${b.borrowed ? '（空宮借對宮）' : ''}`);
  if (b.stars && b.stars.length) parts.push(`星曜：${b.stars.join('、')}`);
  if (b.mutagen) parts.push(`四化：化${b.mutagen}`);
  if (b.aStars) parts.push(`A 命宮主星：${b.aStars.join('、') || '空宮'}`);
  if (b.bStars) parts.push(`B 命宮主星：${b.bStars.join('、') || '空宮'}`);
  if (b.aTypes || b.bTypes) parts.push(`主星類型：${(b.aTypes || []).join('、') || '—'}／${(b.bTypes || []).join('、') || '—'}${b.commonKeywords && b.commonKeywords.length ? `（共同關鍵詞：${b.commonKeywords.join('、')}）` : ''}`);
  if (b.aSpouseStars || b.bSpouseStars) parts.push(`夫妻宮主星：A ${(b.aSpouseStars || []).join('、') || '空宮'}／B ${(b.bSpouseStars || []).join('、') || '空宮'}`);
  if (b.parentChildPalaceStars || b.childSoulStars) parts.push(`父母子女宮主星：${(b.parentChildPalaceStars || []).join('、') || '空宮'}；子女命宮主星：${(b.childSoulStars || []).join('、') || '空宮'}`);
  // placements 有兩種形狀：落宮型 {star, palace} 與四化交叉型 {star, mutagen, natalPalaceSelf, palaceInOther}
  // （v1.3 退修：四化型原誤讀 palace 欄位而恆顯示「無此星」，改依 palaceInOther 映射）
  if (b.placements) parts.push(`落宮：${b.placements.map((p) => (p.mutagen ? `${p.star}化${p.mutagen}（本命${p.natalPalaceSelf || '—'}）→${p.palaceInOther || '無此星'}` : `${p.star}→${p.palace || '無此星'}`)).join('、')}`);
  if (b.aDayMaster) parts.push(`日主：${b.aDayMaster}／${b.bDayMaster}（${b.relation}）`);
  if (b.aZhi) parts.push(`日支：${b.aZhi}／${b.bZhi}（${(b.relations || []).join('、') || '無合沖刑害'}）`);
  if (b.pair) parts.push(`五合：${b.pair}`);
  if (b.aSeesB) parts.push(`互看十神：A 看 B 為${b.aSeesB}／B 看 A 為${b.bSeesA}`);
  if (b.parentSeesChild) parts.push(`互看十神：父母看子女為${b.parentSeesChild}／子女看父母為${b.childSeesParent}`);
  if (b.parentGender) parts.push(`子女星認定：${b.parentGender === 'male' ? '男命以食傷' : '女命以官殺'}為子女星`);
  if (b.aWuxing && b.bWuxing) parts.push(`五行分布：A ${wxT(b.aWuxing)}／B ${wxT(b.bWuxing)}${b.complements && b.complements.length ? `；互補點：${b.complements.join('；')}` : ''}`);
  return parts.join('；');
}
function synItemHtml(it) {
  return `<div class="r-item">
    <div class="r-text"><span class="chip">${esc(it.tone)}</span> ${esc(it.text)}</div>
    <div class="r-meta">依據：${esc(synBasisText(it.basis)) || '—'}｜規則：${esc(it.rule)}｜出處：${esc(it.source)}</div>
  </div>`;
}
$('#btn-synastry').addEventListener('click', async () => {
  const errBox = $('#synastry-error');
  errBox.hidden = true;
  try {
    const ra = recordById($('#syn-a').value);
    const rb = recordById($('#syn-b').value);
    if (!ra || !rb) throw new Error('請先在命盤庫儲存至少兩筆命盤');
    if (ra.id === rb.id) throw new Error('A、B 方不能是同一筆命盤');
    const body = { profileA: ra.profile, settingsA: ra.settings, profileB: rb.profile, settingsB: rb.settings, relation: $('#syn-relation').value };
    const data = await post('/api/synastry', body);
    synState.lastSynastryBody = body;
    $('#btn-syn-export-html').disabled = false;
    $('#btn-syn-export-json').disabled = false;
    renderSynastry(data.synastry);
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
});
function renderSynastry(syn) {
  const toneChip = Object.entries(syn.summary.byTone).map(([t, n]) => `<span class="chip">${esc(t)}：${n} 條</span>`).join(' ');
  $('#synastry-result').innerHTML = `
    <div class="r-block"><h3>${esc(syn.relationLabel)}：${esc(syn.persons.a.name)} × ${esc(syn.persons.b.name)}</h3>
      <div class="chips">${toneChip}</div>
      <p class="hint">${esc(syn.summary.note)}</p>
    </div>
    <div class="r-block"><h3>紫微依據</h3>${syn.ziwei.map(synItemHtml).join('') || '<p class="hint">無</p>'}</div>
    <div class="r-block"><h3>八字依據</h3>${syn.bazi.map(synItemHtml).join('') || '<p class="hint">無</p>'}</div>
    ${syn.cautions.map((c) => `<p class="hint">※ ${esc(c)}</p>`).join('')}`;
}
$('#btn-family').addEventListener('click', async () => {
  const errBox = $('#family-error');
  errBox.hidden = true;
  try {
    const ids = $$('.fam-check:checked').map((el) => el.value);
    if (ids.length < 2 || ids.length > 8) throw new Error('請勾選 2–8 位家庭成員');
    const members = ids.map((id) => { const r = recordById(id); return { profile: r.profile, settings: r.settings }; });
    const data = await post('/api/family', { members });
    renderFamily(data.familyCompare);
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
});
function renderFamily(fam) {
  const head = fam.members.map((m) => `<th>${esc(m.name)}</th>`).join('');
  const rows = fam.rows.map((r) => `<tr><td class="rowh">${esc(r.field)}</td>${r.values.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('');
  const matrix = fam.members.map((m, i) => `<tr><td class="rowh">${esc(m.name)}</td>${fam.pairwiseDayMaster[i].map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('');
  $('#family-result').innerHTML = `
    <div class="tbl-scroll"><table class="grid"><tr><th>欄位</th>${head}</tr>${rows}</table></div>
    ${fam.sharedNotes.length ? `<p style="margin:10px 0 4px"><b>共同點</b></p><ul>${fam.sharedNotes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <p style="margin:10px 0 4px"><b>日主五行關係矩陣</b>（列看欄）</p>
    <div class="tbl-scroll"><table class="grid"><tr><th></th>${head}</tr>${matrix}</table></div>
    ${fam.cautions.map((c) => `<p class="hint">※ ${esc(c)}</p>`).join('')}`;
}
function downloadFile(filename, mime, content) {
  const blob = new Blob([typeof content === 'string' ? content : JSON.stringify(content, null, 2)], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
async function runExport(format, extra = {}) {
  const errBox = $('#export-error');
  errBox.hidden = true;
  try {
    const body = {
      profile: readForm(), settings: effectiveSettings(), format,
      includeInterpretation: $('#exp-include-interpretation').checked,
      ...extra,
    };
    const data = await post('/api/export', body);
    if (format === 'html') {
      const w = window.open('', '_blank');
      if (!w) throw new Error('瀏覽器阻擋了新視窗，請允許彈出視窗後再試');
      w.document.write(data.content);
      w.document.close();
    } else {
      downloadFile(data.filename, data.mime, data.content);
    }
    return data;
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
}
$('#btn-export-json').addEventListener('click', () => runExport('json'));
$('#btn-export-svg').addEventListener('click', () => runExport('svg', { includeInterpretation: false }));
$('#btn-export-html').addEventListener('click', () => runExport('html'));
/* ── v2.2：AI 完整解讀資料包 ─────────────────────────
 * 一鍵產生完整列印頁（裝置端組裝：命盤＋解讀＋飛星＋未來十年流年），
 * 開新視窗供使用者列印另存 PDF 後上傳外部 AI。姓名顯示為選配，
 * 預設隱藏（隱私）；既有匯出功能不受影響。 */
$('#btn-export-ai-pack').addEventListener('click', async () => {
  const errBox = $('#ai-pack-error');
  errBox.hidden = true;
  try {
    const body = {
      profile: readForm(), settings: effectiveSettings(), format: 'ai-pack',
      showName: $('#exp-aipack-show-name').checked,
    };
    const data = await post('/api/export', body);
    const w = window.open('', '_blank');
    if (!w) throw new Error('瀏覽器阻擋開啟新視窗，請允許彈出視窗後再試');
    w.document.write(data.content);
    w.document.close();
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
});
/* ── v2.2 FIX2：AI 資料包「下載 HTML 版」備援 ──
 * 與主按鈕同一 /api/export（format:'ai-pack'、showName 同 checkbox），
 * 改走 downloadFile 直接下載自包含 HTML 檔，不開新視窗（手機備援路徑）。 */
$('#btn-export-ai-pack-html').addEventListener('click', async () => {
  const errBox = $('#ai-pack-error');
  errBox.hidden = true;
  try {
    const body = {
      profile: readForm(), settings: effectiveSettings(), format: 'ai-pack',
      showName: $('#exp-aipack-show-name').checked,
    };
    const data = await post('/api/export', body);
    downloadFile(data.filename, data.mime, data.content);
  } catch (e) {
    errBox.textContent = e.message;
    errBox.hidden = false;
  }
});
/* ── v2.2：關於本系統（頁尾彈出視窗） ── */
(() => {
  const dlg = $('#about-dialog');
  if (!dlg) return;
  $('#btn-about').addEventListener('click', () => {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  });
  $('#btn-about-close').addEventListener('click', () => {
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg && typeof dlg.close === 'function') dlg.close(); });
})();
$('#btn-syn-export-html').addEventListener('click', async () => {
  if (!synState.lastSynastryBody) return;
  const b = synState.lastSynastryBody;
  await runExport('html', {
    profile: b.profileA, settings: b.settingsA,
    synastry: { profileB: b.profileB, settingsB: b.settingsB, relation: b.relation },
  });
});
$('#btn-syn-export-json').addEventListener('click', async () => {
  if (!synState.lastSynastryBody) return;
  const b = synState.lastSynastryBody;
  await runExport('json', {
    profile: b.profileA, settings: b.settingsA,
    synastry: { profileB: b.profileB, settingsB: b.settingsB, relation: b.relation },
  });
});
$('#file-import-chart').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const errBox = $('#export-error');
  errBox.hidden = true;
  try {
    const payload = JSON.parse(await file.text());
    if (!payload || payload.kind !== 'chart-export' || !payload.record) {
      throw new Error('不是本系統的單盤 JSON 匯出檔（kind 須為 chart-export）');
    }
    const preview = importPreviewSummary({ profiles: [payload.record] }); // v2.1：匯入前預覽與確認
    if (preview && !window.confirm(preview)) { e.target.value = ''; return; }
    const result = await post('/api/profiles/import', { profiles: [payload.record] });
    alert(`匯入完成：共 ${result.total} 筆（新增 ${result.created}、更新 ${result.updated}），已存入命盤庫`);
    loadSynastrySelectors();
  } catch (err) {
    errBox.textContent = `匯入失敗：${err.message}`;
    errBox.hidden = false;
  }
  e.target.value = '';
});

/* ── 初始化 ───────────────────────────────── */
(async function init() {
  syncFormVisibility();
  updateSaveModeUI();
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  $('#f-target-date').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  $('#f-tl-from').value = now.getFullYear() - 5;
  $('#f-tl-to').value = now.getFullYear() + 9;
  try {
    const data = await api('/api/settings-meta');
    state.settingsMeta = data.settings;
    loadSettings();
    renderSettingsForm();
    syncAdvancedFromSettings();
  } catch (e) {
    $('#chart-results').innerHTML = `<p class="error">無法連接本機服務：${esc(e.message)}</p>`;
  }
})();
