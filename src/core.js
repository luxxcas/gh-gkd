/*
 * GGKD shared background service (layer 2b: business orchestration).
 *   common.js  — pure domain logic (settings, URL rules, sorting, formatting)
 *   probe.js   — replaceable speed measurement engine (owns all probe strategy)
 *   core.js    — this file: storage, settings, history, updates, menus, messaging
 *   adapters   — background.js (Firefox MV2) / chromium/background.js (MV3)
 *
 * Speed measurement is fully delegated to the injected GGKDProbe engine; this
 * file never inspects probe parameters or fetches benchmark URLs. Swapping
 * probe.js replaces the algorithm without changing anything here.
 */
function createGGKDCore(api) {
  "use strict";

  const Probe = typeof GGKDProbe !== "undefined" ? GGKDProbe : null;
  const {
    defaultSettings,
    normalizeSettings,
    normalizeSource,
    validateSourceInput,
    pickBestSource,
    sortSources,
    buildAcceleratedUrl,
    detectGithubDownload
  } = GHAccel;
  const { PROBE_URLS, newProbePlan, PROBE_ROUNDS_MAX, PROBE_TIEBREAK_RATIO } = Probe || {};

  const probe = Probe.createEngine({
    fetch, performance, setTimeout, clearTimeout, AbortController
  });

  const HISTORY_LIMIT = 8;
  let testing = false;
  let badgeTimer = null;
  let keepAliveActive = false;
  const lastTestAt = Object.create(null);

  const SINGLE_RETEST_COOLDOWN_MS = 3000;
  const PROBE_PLAN_TTL_MS = 5 * 60 * 1000;

  function startKeepAlive() {
    if (!keepAliveActive) { keepAliveActive = true; api.keepAlive(true); }
  }
  function stopKeepAlive() {
    if (keepAliveActive) { keepAliveActive = false; api.keepAlive(false); }
  }

  /** Compare release tags like "2.1.0-beta12" vs "2.1.0" or "2.2.0-beta1". */
  function compareTags(a, b) {
    const parse = (tag) => {
      const m = String(tag || "").replace(/^v/, "").match(/^(\d+(?:\.\d+)*)(?:-beta(\d+))?/i);
      return m
        ? { nums: m[1].split(".").map(Number), beta: m[2] ? Number(m[2]) : Infinity }
        : { nums: [0], beta: 0 };
    };
    const pa = parse(a), pb = parse(b);
    for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
      const d = (pa.nums[i] || 0) - (pb.nums[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return pa.beta === pb.beta ? 0 : pa.beta > pb.beta ? 1 : -1;
  }

  /** Daily gate lives in the background so reopening a popup can never bypass it. */
  async function checkUpdate(auto) {
    const current = api.getVersion();
    const state = await getState();
    if (auto && state.lastUpdateCheckAt && Date.now() - state.lastUpdateCheckAt < 86400000) {
      return {
        ok: true, cached: true, current,
        latest: (state.updateCheck && state.updateCheck.latest) || null
      };
    }
    await api.storage.set({ lastUpdateCheckAt: Date.now() });
    try {
      const response = await fetch("https://api.github.com/repos/luxxcas/gh-gkd/releases?per_page=20", {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "GGKD" },
        cache: "no-store"
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const list = await response.json();
      if (!Array.isArray(list) || !list.length) throw new Error("暂无发布信息");
      // Only stable (non-prerelease) releases are user-facing upgrades; beta
      // tags are internal test builds and must never trigger an update prompt.
      let best = null;
      for (const item of list) {
        if (item.prerelease || item.draft) continue;
        const tag = item.tag_name || "";
        if (compareTags(tag, current) > 0 && (!best || compareTags(tag, best.tag) > 0)) {
          best = { tag, url: item.html_url };
        }
      }
      await api.storage.set({
        updateCheck: { at: Date.now(), checkedVersion: current, latest: best, failed: false }
      });
      return { ok: true, current, latest: best };
    } catch (err) {
      await api.storage.set({
        updateCheck: { at: Date.now(), checkedVersion: current, latest: null, failed: true }
      });
      return { ok: false, error: errorText(err) };
    }
  }

  function errorText(err) {
    const msg = (err && err.message) || "";
    if (err && err.name === "AbortError") return "超时";
    if (/timeout|timed out/i.test(msg)) return "超时";
    if (/^HTTP \d+/.test(msg)) return msg;
    return "连接失败";
  }

  /** Single unified badge: a short progress number, with x/y in the hover tooltip. */
  async function setBadge(text, tooltip, clearAfterMs) {
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = null;
    try {
      await api.setBadge(text, tooltip || "GGKD");
      if (text && clearAfterMs) {
        badgeTimer = setTimeout(() => {
          api.setBadge("", "GGKD").catch(() => {});
          badgeTimer = null;
        }, clearAfterMs);
      }
    } catch (_) {}
  }

  async function getState() {
    const stored = await api.storage.get({
      settings: defaultSettings(),
      speedtest: null,
      history: [],
      updateCheck: null,
      lastUpdateCheckAt: 0
    });
    return {
      ...stored,
      settings: normalizeSettings(stored.settings, stored.speedtest),
      testing
    };
  }

  async function saveSettings(settings, speedtest) {
    const normalized = normalizeSettings(settings, speedtest);
    await api.storage.set({ settings: normalized });
    return normalized;
  }

  async function pushHistory(entry) {
    const { history } = await api.storage.get({ history: [] });
    await api.storage.set({ history: [entry, ...(history || [])].slice(0, HISTORY_LIMIT) });
  }

  /**
   * Global and one-by-one tests share one probe file + offset set for 5 minutes
   * so every source is measured on the exact same byte range and stays comparable.
   */
  async function getSharedProbePlan() {
    const { probePlan } = await api.storage.get({ probePlan: null });
    if (probePlan && Date.now() - probePlan.at < PROBE_PLAN_TTL_MS &&
        PROBE_URLS.includes(probePlan.url) &&
        Array.isArray(probePlan.offsets) && probePlan.offsets.length === PROBE_ROUNDS_MAX) {
      return probePlan;
    }
    const plan = { ...newProbePlan(), at: Date.now() };
    await api.storage.set({ probePlan: plan });
    return plan;
  }

  /**
   * Global speedtest: freeze the currently displayed order, publish progress
   * from the probe engine, then persist results and auto-select the fastest.
   */
  async function runSpeedTest() {
    const state = await getState();
    if (testing) return { running: true, speedtest: state.speedtest, settings: state.settings };
    testing = true;
    startKeepAlive();
    const sources = state.settings.sources;
    const plan = await getSharedProbePlan();
    const frozenSources = sortSources(sources, state.speedtest, state.settings.sortMode);
    const frozenOrder = frozenSources.map((s) => s.id);
    let lastResults = {};
    const persist = (currentId, index, total, phase, results) => {
      lastResults = results || lastResults;
      return api.storage.set({
        speedtest: {
          results: { ...lastResults }, running: true, currentId,
          index, total, phase, order: frozenOrder, probeUrl: plan.url
        }
      });
    };
    const onProgress = async ({ source, index, total, phase, results }) => {
      await persist(source ? source.id : null, index, total, phase, results);
      if (source) {
        const review = phase === "spread" || phase === "tiebreak";
        await setBadge(review ? "核" : String(index),
          phase === "spread" ? "GGKD · 波动复核 " + index + "/" + total
            : phase === "tiebreak" ? "GGKD · 复核 " + index + "/" + total
            : "GGKD · 测速 " + index + "/" + total);
      }
    };
    try {
      const out = await probe.runFullProbe({
        sources: frozenSources, plan, onProgress,
        onResult: (source, summary) => {
          if (summary.status === "ok") lastTestAt[source.id] = Date.now();
        }
      });
      lastResults = out.results;
      // Tie-break only close top contenders (within 1.2x), max 2 sources.
      const okSources = frozenSources
        .filter((s) => out.results[s.id] && out.results[s.id].status === "ok")
        .sort((a, b) => out.results[b.id].speedBps - out.results[a.id].speedBps);
      if (!out.aborted && okSources.length >= 2 &&
          out.results[okSources[0].id].speedBps <= out.results[okSources[1].id].speedBps * PROBE_TIEBREAK_RATIO) {
        for (let i = 0; i < 2; i++) {
          const source = okSources[i];
          await persist(source.id, i + 1, 2, "tiebreak", out.results);
          await setBadge("核", "GGKD · 复核 " + (i + 1) + "/2");
          const r = await probe.measureSource(source, plan);
          if (r.status === "ok") {
            const prev = out.results[source.id];
            const speedBps = (prev.speedBps + r.speedBps) / 2;
            const minBps = Math.min(prev.minBps === undefined ? speedBps : prev.minBps,
              r.minBps === undefined ? speedBps : r.minBps);
            const maxBps = Math.max(prev.maxBps === undefined ? speedBps : prev.maxBps,
              r.maxBps === undefined ? speedBps : r.maxBps);
            const tieLog = probe.sampleLog(r);
            out.log.tiebreak[source.id] = tieLog;
            out.results[source.id] = { status: "ok", speedBps, minBps, maxBps };
            out.log.results[source.id] = Math.round(speedBps / 1024) + "KB/s";
            // Keep samples in sync with results so diagnostics never disagree.
            out.log.samples[source.id] = {
              ...out.log.samples[source.id],
              speedKBs: Math.round(speedBps / 1024),
              minKBs: Math.round(minBps / 1024),
              maxKBs: Math.round(maxBps / 1024),
              tiebreak: tieLog
            };
          }
        }
      }
      const speedtest = { results: out.results, measuredAt: new Date().toISOString() };
      await api.storage.set({ speedtest, probeLog: JSON.stringify(out.log) });
      const bestId = pickBestSource(sources, speedtest);
      const current = await getState();
      const settings = bestId && current.settings.sources.some((s) => s.id === bestId)
        ? await saveSettings({ ...current.settings, selectedId: bestId }, speedtest)
        : current.settings;
      testing = false;
      if (out.aborted) await setBadge("!", "GGKD · 当前网络不可用", 2000);
      else await setBadge("✓", "GGKD", 1500);
      return { speedtest, settings, aborted: out.aborted };
    } catch (err) {
      testing = false;
      await api.storage.set({ speedtest: { results: lastResults, measuredAt: new Date().toISOString() } });
      await setBadge("");
      throw err;
    } finally {
      stopKeepAlive();
    }
  }

  /** Manual single-source test: identical probe engine + shared plan. */
  async function runSingleSpeedTest(id) {
    const state = await getState();
    const source = state.settings.sources.find((s) => s.id === id);
    if (!source) return { ok: false, error: "源不存在" };
    if (testing) return { running: true, speedtest: state.speedtest };
    const results = { ...((state.speedtest && state.speedtest.results) || {}) };
    if (results[id] && Date.now() - (lastTestAt[id] || 0) < SINGLE_RETEST_COOLDOWN_MS) {
      return { ok: true, cached: true, result: results[id], speedtest: state.speedtest };
    }
    testing = true;
    startKeepAlive();
    try {
      const plan = await getSharedProbePlan();
      await api.storage.set({
        speedtest: { results, running: true, single: true, currentId: id, probeUrl: plan.url }
      });
      await setBadge("测", "GGKD · 单源测速中");
      const r = await probe.measureSource(source, plan);
      results[id] = probe.compactResult(r);
      if (r.status === "ok") lastTestAt[id] = Date.now();
      const speedtest = { results, measuredAt: new Date().toISOString() };
      await api.storage.set({
        speedtest,
        probeLog: JSON.stringify({
          at: new Date().toISOString(),
          plan: { url: plan.url, offsets: plan.offsets },
          singleId: id,
          sample: probe.sampleLog(r)
        })
      });
      testing = false;
      await setBadge("✓", "GGKD", 1500);
      return { ok: true, speedtest, result: results[id] };
    } catch (err) {
      testing = false;
      await api.storage.set({ speedtest: { results, measuredAt: new Date().toISOString() } });
      await setBadge("");
      throw err;
    } finally {
      stopKeepAlive();
    }
  }

  async function convertLink(url, sourceId) {
    const detected = detectGithubDownload(url, "https://github.com/", false);
    if (!detected) return { ok: false, reason: "not-github" };
    const state = await getState();
    if (!state.settings.enabled) return { ok: false, reason: "disabled" };
    const id = sourceId || state.settings.selectedId;
    const acceleratedUrl = buildAcceleratedUrl(detected.href, { ...state.settings, selectedId: id });
    if (!acceleratedUrl) return { ok: false, reason: "no-source" };
    const copied = await api.writeClipboard(acceleratedUrl);
    await pushHistory({
      originalUrl: detected.href, acceleratedUrl, sourceId: id, at: new Date().toISOString()
    });
    await setBadge("✓", "GGKD", 1500);
    return { ok: true, copied, acceleratedUrl, sourceId: id };
  }

  async function handleMessage(message) {
    if (!message || typeof message.type !== "string") return undefined;
    switch (message.type) {
      case "GET_STATE":
        return getState();
      case "UPDATE_SETTINGS": {
        const state = await getState();
        return saveSettings({ ...state.settings, ...message.patch }, state.speedtest);
      }
      case "ADD_SOURCE": {
        const check = validateSourceInput(message.input);
        if (!check.ok) return { ok: false, error: check.error };
        const source = normalizeSource(message.input, message.note);
        const state = await getState();
        if (state.settings.sources.some((s) => s.id === source.id)) {
          return { ok: false, error: "该源已存在" };
        }
        const settings = await saveSettings(
          { ...state.settings, sources: [...state.settings.sources, source] }, state.speedtest
        );
        return { ok: true, settings, id: source.id };
      }
      case "DELETE_SOURCE": {
        const state = await getState();
        if (state.settings.sources.length <= 1) return { ok: false, error: "至少保留一个源" };
        const sources = state.settings.sources.filter((s) => s.id !== message.id);
        if (sources.length === state.settings.sources.length) return { ok: false, error: "源不存在" };
        const selectedId = state.settings.selectedId === message.id ? sources[0].id : state.settings.selectedId;
        return {
          ok: true,
          settings: await saveSettings({ ...state.settings, sources, selectedId }, state.speedtest)
        };
      }
      case "RESTORE_BUILTINS": {
        const state = await getState();
        const existing = new Set(state.settings.sources.map((s) => s.id));
        const missing = GHAccel.BUILTIN_SOURCES.filter((s) => !existing.has(s.id));
        if (!missing.length) return { ok: true, settings: state.settings };
        return {
          ok: true,
          settings: await saveSettings(
            { ...state.settings, sources: [...state.settings.sources, ...missing] }, state.speedtest
          )
        };
      }
      case "REORDER_SOURCES": {
        const state = await getState();
        if (!Array.isArray(message.ids)) return { ok: false };
        const byId = new Map(state.settings.sources.map((s) => [s.id, s]));
        const reordered = message.ids.map((id) => byId.get(id)).filter(Boolean);
        if (reordered.length !== state.settings.sources.length) return { ok: false };
        return {
          ok: true,
          settings: await saveSettings({ ...state.settings, sources: reordered }, state.speedtest)
        };
      }
      case "RUN_SPEEDTEST":
        return runSpeedTest();
      case "RUN_SINGLE_SPEEDTEST":
        return runSingleSpeedTest(message.id);
      case "CHECK_UPDATE":
        return checkUpdate(!!message.auto);
      case "OPEN_URL":
        if (message.url && /^https:\/\//i.test(message.url)) api.openUrl(message.url);
        return { ok: true };
      case "EXPORT_SETTINGS":
        return (await getState()).settings;
      case "IMPORT_SETTINGS": {
        if (!message.data || typeof message.data !== "object") return { ok: false, error: "配置格式不对" };
        return { ok: true, settings: await saveSettings(normalizeSettings(message.data), null) };
      }
      case "NOTIFY_CONVERTED":
        await pushHistory({
          originalUrl: message.originalUrl,
          acceleratedUrl: message.acceleratedUrl,
          sourceId: message.sourceId,
          at: new Date().toISOString()
        });
        await setBadge("✓", "GGKD", 1500);
        return { ok: true };
      case "RECORD_COPY":
        return convertLink(message.url, message.sourceId);
      case "COPY_TEXT":
        return api.writeClipboard(message.text || "");
      case "CLEAR_HISTORY":
        await api.storage.set({ history: [] });
        return { ok: true };
      default:
        return undefined;
    }
  }

  async function onContextMenu(info) {
    let url = info.linkUrl || (info.selectionText && info.selectionText.trim());
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    const detected = detectGithubDownload(url, "https://github.com/", false);
    if (!detected) return setBadge("!", "GGKD", 1500);
    await convertLink(detected.href);
  }

  function initMenus() {
    api.createMenu("copy-gh-accelerated-link", "复制 GitHub 加速链接", onContextMenu);
  }

  return { handleMessage, initMenus };
}
