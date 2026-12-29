'use strict';
/**
 * v2.2 網頁版裝置端 API 適配層（純前端、無伺服器）。
 * 與 v2.1 的差異：版號 2.2.0；/api/export 新增 format='ai-pack'
 * （AI 完整解讀資料包，於裝置端組裝 chart／解讀／飛星／未來十年
 * 時間軸後交 buildAiPack 呈現）與 html 格式帶入 displayVersion。
 *
 * 前端（web-v21/app.js）沿用 v2.0.0 的單一 api() 包裝呼叫 /api/* 路徑；
 * 本層攔截這些 fetch，改於瀏覽器裝置端以打包引擎（window.ZiweiEngine）
 * 同步運算後回應。路由、回應形狀、狀態碼與錯誤訊息逐項對齊 v2.0.0
 * server.js：運算端點回 200、命盤新增回 201、找不到紀錄回 404、
 * 其餘例外回 400 { error }。非 /api/ 的請求一律放行原始 fetch
 * （本站不應有任何外部請求；試用版以此攔截層留存請求紀錄供查核）。
 *
 * 資料邊界：命盤庫底層為 localStorage（v21/storage-browser.js），
 * 出生資料不離開裝置、不發出任何網路請求。
 */
(function () {
  const E = globalThis.ZiweiEngine;
  if (!E) throw new Error('ZiweiEngine 未載入：engine.bundle.js 必須先於 client-api.js 載入');
  const WEB_VERSION = '2.2.0';
  const requestLog = [];

  function jsonResponse(status, obj) {
    const text = JSON.stringify(obj);
    if (typeof Response === 'function') {
      return new Response(text, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    }
    // 極舊環境無 Response 建構子時，以最小相容物件回應（前端僅用 ok／json()）。
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  }

  function parseBody(options) {
    const raw = options && options.body;
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { throw new Error('請求內容不是合法 JSON'); }
  }

  /** 與 server.js 路由逐項對齊的裝置端分派器。回傳 Promise<Response 相容物件>。 */
  async function handleApi(pathname, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    requestLog.push({ pathname, method, handled: 'device', external: false, at: new Date().toISOString() });
    try {
      const p = pathname;
      if (p === '/api/health') return jsonResponse(200, { ok: true, app: 'ziwei-bazi-system', version: WEB_VERSION });
      if (p === '/api/settings-meta' && method === 'GET') return jsonResponse(200, { settings: E.settingsMeta() });

      if (p === '/api/chart' && method === 'POST') {
        const body = parseBody(options);
        return jsonResponse(200, E.buildChart(body.profile, body.settings || {}));
      }
      if (p === '/api/flying' && method === 'POST') {
        const body = parseBody(options);
        const chart = E.buildChart(body.profile, body.settings || {});
        return jsonResponse(200, { flyingStars: E.computeFlying(chart) });
      }
      if (p === '/api/hours' && method === 'POST') {
        const body = parseBody(options);
        return jsonResponse(200, E.compareHours(body.profile, body.settings || {}));
      }
      if (p === '/api/interpret' && method === 'POST') {
        const body = parseBody(options);
        const chart = E.buildChart(body.profile, body.settings || {});
        return jsonResponse(200, { interpretation: E.interpretChart(chart) });
      }
      if (p === '/api/fortune' && method === 'POST') {
        const body = parseBody(options);
        const chart = E.buildChart(body.profile, body.settings || {});
        const out = {};
        if (body.targetDate) out.fortune = E.buildFortune(chart, body.targetDate);
        if (body.timeline) out.timeline = E.buildTimeline(chart, body.timeline.fromYear, body.timeline.toYear);
        if (!out.fortune && !out.timeline) throw new Error('請提供 targetDate（單日運勢）或 timeline（年度時間軸）');
        return jsonResponse(200, out);
      }
      if (p === '/api/synastry' && method === 'POST') {
        const body = parseBody(options);
        const shared = body.settings || {};
        const chartA = E.buildChart(body.profileA, body.settingsA || shared);
        const chartB = E.buildChart(body.profileB, body.settingsB || shared);
        return jsonResponse(200, { synastry: E.buildSynastry(chartA, chartB, body.relation) });
      }
      if (p === '/api/family' && method === 'POST') {
        const body = parseBody(options);
        if (!Array.isArray(body.members)) throw new Error('members 必須是陣列（每項為 { profile, settings? }）');
        const charts = body.members.map((m) => E.buildChart(m && m.profile, (m && m.settings) || body.settings || {}));
        return jsonResponse(200, { familyCompare: E.buildFamilyCompare(charts) });
      }
      if (p === '/api/export' && method === 'POST') {
        const body = parseBody(options);
        const settings = body.settings || {};
        const chart = E.buildChart(body.profile, settings);
        if (body.format === 'ai-pack') {
          // AI 完整解讀資料包：解讀／飛星／未來十年流年皆於裝置端以同一引擎組裝
          const interpretation = E.interpretChart(chart);
          const flyingStars = E.computeFlying(chart);
          const nowYear = new Date().getFullYear();
          const timeline = E.buildTimeline(chart, nowYear, nowYear + 9);
          return jsonResponse(200, E.buildAiPack({
            chart, interpretation, flyingStars, timeline,
            showName: !!body.showName, displayVersion: WEB_VERSION,
          }));
        }
        const input = { format: body.format, chart, profile: body.profile, settings, displayVersion: WEB_VERSION };
        if (body.includeInterpretation) input.interpretation = E.interpretChart(chart);
        if (body.synastry) {
          const s = body.synastry;
          const chartB = E.buildChart(s.profileB, s.settingsB || settings);
          input.synastry = E.buildSynastry(chart, chartB, s.relation);
        }
        if (body.family) {
          if (!Array.isArray(body.family.members)) throw new Error('family.members 必須是陣列');
          input.familyCompare = E.buildFamilyCompare(
            body.family.members.map((m) => E.buildChart(m && m.profile, (m && m.settings) || settings)),
          );
        }
        return jsonResponse(200, E.buildExport(input));
      }

      if (p === '/api/profiles' && method === 'GET') return jsonResponse(200, { profiles: E.profiles.list() });
      if (p === '/api/profiles' && method === 'POST') {
        const body = parseBody(options);
        return jsonResponse(201, { profile: E.profiles.create(body) });
      }
      if (p === '/api/profiles/export' && method === 'GET') return jsonResponse(200, E.profiles.exportAll());
      if (p === '/api/profiles/import' && method === 'POST') {
        const body = parseBody(options);
        return jsonResponse(200, E.profiles.importAll(body));
      }
      const m = p.match(/^\/api\/profiles\/([^/]+)$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        if (method === 'GET') {
          const rec = E.profiles.get(id);
          return rec ? jsonResponse(200, { profile: rec }) : jsonResponse(404, { error: '找不到命盤紀錄' });
        }
        if (method === 'PUT') {
          const body = parseBody(options);
          return jsonResponse(200, { profile: E.profiles.update(id, body) });
        }
        if (method === 'DELETE') {
          E.profiles.remove(id);
          return jsonResponse(200, { ok: true });
        }
      }

      if (p.startsWith('/api/')) return jsonResponse(404, { error: 'API 路徑不存在' });
      return jsonResponse(404, { error: '路徑不存在' });
    } catch (e) {
      return jsonResponse(400, { error: (e && e.message) || String(e) });
    }
  }

  const originalFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
  globalThis.fetch = function (input, init) {
    const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    let url = null;
    try { url = new URL(rawUrl, (globalThis.location && globalThis.location.href) || 'http://localhost/'); } catch { /* 無法解析者放行 */ }
    if (url && url.pathname.startsWith('/api/')) {
      const options = init || (input && typeof input === 'object' ? { method: input.method, body: undefined } : {});
      return handleApi(url.pathname, options);
    }
    // 非 /api/ 請求：記錄後放行（試用查核用；本站設計上不應發生外部請求）。
    requestLog.push({ pathname: url ? url.pathname : rawUrl, method: (init && init.method) || 'GET', external: true, at: new Date().toISOString() });
    if (!originalFetch) return Promise.reject(new Error('此環境不支援 fetch'));
    return originalFetch(input, init);
  };

  globalThis.ZiweiClientApi = { version: WEB_VERSION, handleApi, requestLog };
})();
