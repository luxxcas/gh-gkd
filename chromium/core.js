/*
 * GGKD shared background service (layer 2 of 3):
 *   common.js  — pure logic, no browser APIs (settings, URL rules, probe math)
 *   core.js    — this file: storage, speedtest, updates, source management
 *   adapters   — background.js (Firefox MV2) / chromium/background.js (MV3)
 * Browser differences are injected through api so both editions share one logic path.
 */
function createGGKDCore(api) {
  "use strict";

  const {
    PROBE_URLS,
    newProbePlan,
    PROBE_TOUCH_BYTES,
    PROBE_TOUCH_TIMEOUT_MS,
    PROBE_WARMUP_BYTES,
    PROBE_SAMPLE_BYTES,
    PROBE_MIN_BYTES,
    PROBE_ROUND_TIMEOUT_MS,
    PROBE_ROUNDS,
    PROBE_CONVERGE_RATIO,
    PROBE_ROUNDS_MAX,
    PROBE_INTER_SOURCE_PAUSE_MS,
    PROBE_TOTAL_BUDGET_MS,
    PROBE_RANGE_SPAN,
    probeRange,
    summarizeRounds,
    defaultSettings,
    normalizeSettings,
    normalizeSource,
    validateSourceInput,
    pickBestSource,
    buildAcceleratedUrl,
    detectGithubDownload
  } = GHAccel;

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
    // Claim the daily slot before network I/O: concurrent popups cannot double-check.
    await api.storage.set({ lastUpdateCheckAt: Date.now() });
    try {
      const response = await fetch("https://api.github.com/repos/luxxcas/gh-gkd/releases?per_page=20", {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "GGKD" },
        cache: "no-store"
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const list = await response.json();
      if (!Array.isArray(list) || !list.length) throw new Error("暂无发布信息");
      let best = null;
      for (const item of list) {
        const tag = item.tag_name || "";
        if (compareTags(tag, current) > 0 && (!best || compareTags(tag, best.tag) > 0)) {
          best = { tag, url: item.html_url, prerelease: !!item.prerelease };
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
   * Manual one-by-one tests share one probe file + offset set for 5 minutes so
   * sources measured separately remain comparable; expired plans are replaced.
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

  /** Cheap warm-up touch (no speed recorded): equalize DNS/TLS/proxy state. */
  async function touchSource(source, plan, roundIndex, timeoutMs) {
    const controller = new AbortController();
    let got = 0;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(source.prefix + plan.url, {
        method: "GET",
        headers: {
          Range: probeRange(PROBE_TOUCH_BYTES, plan.offsets[roundIndex % plan.offsets.length]),
          "Cache-Control": "no-cache"
        },
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok && response.status !== 206) return false;
      if (!response.body) return false;
      const reader = response.body.getReader();
      try {
        while (got < PROBE_TOUCH_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          got += value.byteLength;
        }
      } catch (_) {}
      finally {
        try { reader.cancel(); } catch (_) {}
        try { reader.releaseLock(); } catch (_) {}
      }
      return got > 0;
    } catch (_) {
      return false;
    } finally { clearTimeout(timer); }
  }

  /** One byte-based steady-state round: discard warmup, time the next fixed sample. */
  async function measureRound(source, plan, roundIndex, signal) {
    let response;
    try {
      response = await fetch(source.prefix + plan.url, {
        method: "GET",
        headers: {
          Range: probeRange(PROBE_RANGE_SPAN, plan.offsets[roundIndex % plan.offsets.length]),
          "Cache-Control": "no-cache"
        },
        cache: "no-store",
        signal
      });
    } catch (err) {
      err.partialBytes = 0;
      throw err;
    }
    if (response.status !== 206 && !response.ok) {
      const err = new Error("HTTP " + response.status);
      err.partialBytes = 0;
      throw err;
    }
    if (!response.body) {
      const err = new Error("无响应数据流");
      err.partialBytes = 0;
      throw err;
    }

    const reader = response.body.getReader();
    let firstAt = null;
    let sampleStartAt = null;
    let totalBytes = 0;
    let sampleBytes = 0;
    let endedAt = 0;
    let readError = null;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const now = performance.now();
        if (firstAt === null) firstAt = now;
        totalBytes += value.byteLength;
        endedAt = now;
        if (sampleStartAt === null) {
          if (totalBytes >= PROBE_WARMUP_BYTES) {
            sampleStartAt = now;
            sampleBytes = Math.max(0, totalBytes - PROBE_WARMUP_BYTES);
            if (sampleBytes >= PROBE_SAMPLE_BYTES) { await reader.cancel(); break; }
          }
          continue;
        }
        sampleBytes += value.byteLength;
        if (sampleBytes >= PROBE_SAMPLE_BYTES) {
          await reader.cancel();
          break;
        }
      }
    } catch (err) {
      readError = err;
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }
    if (sampleStartAt !== null && sampleBytes >= PROBE_MIN_BYTES) {
      const elapsedMs = Math.max(1, endedAt - sampleStartAt);
      return { speedBps: (sampleBytes / elapsedMs) * 1000, bytes: totalBytes };
    }
    if (firstAt !== null && totalBytes >= PROBE_MIN_BYTES) {
      const end = readError && readError.name === "AbortError" ? performance.now() : endedAt;
      const elapsedMs = Math.max(1, end - firstAt);
      return { speedBps: (totalBytes / elapsedMs) * 1000, bytes: totalBytes };
    }
    const err = readError || new Error("样本不足");
    err.partialBytes = totalBytes;
    throw err;
  }

  /** One bounded round attempt with its own timeout. */
  async function probeOnce(source, plan, roundIndex, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const r = await measureRound(source, plan, roundIndex, controller.signal);
      return { ok: true, speedBps: r.speedBps, bytes: r.bytes };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    } finally { clearTimeout(timer); }
  }

  /** Keep only fields the UI needs; drop transient sample/round diagnostics. */
  function compactResult(result) {
    if (!result || result.status !== "ok") {
      return { status: "error", error: (result && result.error) || "连接失败" };
    }
    return { status: "ok", speedBps: result.speedBps };
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Round-robin speedtest: warm all sources first (equal handshake state), then
   * measure every source in the same order each round (equal time window), and
   * store a compact JSON diagnostic log for troubleshooting.
   */
  async function runSpeedTest() {
    const state = await getState();
    if (testing) return { running: true, speedtest: state.speedtest, settings: state.settings };
    testing = true;
    startKeepAlive();
    const sources = state.settings.sources;
    const results = {};
    const samples = Object.create(null);
    for (const s of sources) samples[s.id] = [];
    const log = { at: new Date().toISOString(), rounds: [], results: {} };
    const plan = { ...newProbePlan(), at: Date.now() };
    await api.storage.set({ probePlan: plan });
    const startedAt = performance.now();
    const persist = (currentId, index, total, phase) => api.storage.set({
      speedtest: {
        results: { ...results }, running: true, currentId,
        index, total, phase, probeUrl: plan.url
      }
    });
    try {
      // Pass 0: touch every source equally so no source (or later manual test)
      // gets an unfair advantage from warmed DNS/TLS/proxy connections.
      let touchOk = 0;
      let touchFails = 0;
      for (let i = 0; i < sources.length; i++) {
        if (performance.now() - startedAt > PROBE_TOTAL_BUDGET_MS) break;
        await persist(sources[i].id, i + 1, sources.length, "warmup");
        await setBadge("热", "GGKD · 预热 " + (i + 1) + "/" + sources.length);
        const ok = await touchSource(sources[i], plan, 0, PROBE_TOUCH_TIMEOUT_MS);
        if (ok) { touchOk++; touchFails = 0; } else touchFails++;
        // Systemic outage: three dead links in a row with zero successes.
        if (!touchOk && touchFails >= 3) break;
      }
      if (!touchOk && touchFails >= 3) {
        for (const s of sources) results[s.id] = { status: "error", error: "超时" };
        log.results = Object.fromEntries(Object.entries(results).map(([id, r]) => [id, r.error]));
        const speedtest = { results, measuredAt: new Date().toISOString(), aborted: true };
        await api.storage.set({ speedtest, probeLog: JSON.stringify(log) });
        testing = false;
        await setBadge("!", "GGKD · 当前网络不可用", 2000);
        return { speedtest, settings: state.settings, aborted: true };
      }
      // Rounds: same order for all sources each round, close together in time.
      for (let r = 0; r < PROBE_ROUNDS; r++) {
        const roundSpeeds = [];
        for (let i = 0; i < sources.length; i++) {
          if (performance.now() - startedAt > PROBE_TOTAL_BUDGET_MS) break;
          const source = sources[i];
          await persist(source.id, i + 1, sources.length, "round" + (r + 1));
          await setBadge(String(i + 1), "GGKD · 第 " + (r + 1) + "/" + PROBE_ROUNDS +
            " 轮 " + (i + 1) + "/" + sources.length);
          const res = await probeOnce(source, plan, r, PROBE_ROUND_TIMEOUT_MS);
          roundSpeeds.push([source.id, res.ok ? Math.round(res.speedBps) : 0]);
          if (res.ok) {
            samples[source.id].push(res.speedBps);
            const sum = summarizeRounds(samples[source.id]);
            results[source.id] = { status: "ok", speedBps: sum.median };
            lastTestAt[source.id] = Date.now();
          } else if (!results[source.id]) {
            results[source.id] = { status: "error", error: res.error };
          }
          if (i < sources.length - 1) await sleep(PROBE_INTER_SOURCE_PAUSE_MS);
        }
        log.rounds.push(roundSpeeds);
      }
      log.results = Object.fromEntries(Object.entries(results).map(([id, r]) =>
        [id, r.status === "ok" ? Math.round(r.speedBps / 1024) + "KB/s" : r.error]));
      for (const source of sources) {
        if (!results[source.id]) results[source.id] = { status: "error", error: "超时" };
      }
      const speedtest = { results, measuredAt: new Date().toISOString() };
      await api.storage.set({ speedtest, probeLog: JSON.stringify(log) });
      const bestId = pickBestSource(sources, speedtest);
      const current = await getState();
      const settings = bestId && current.settings.sources.some((s) => s.id === bestId)
        ? await saveSettings({ ...current.settings, selectedId: bestId }, speedtest)
        : current.settings;
      testing = false;
      await setBadge("✓", "GGKD", 1500);
      return { speedtest, settings };
    } catch (err) {
      testing = false;
      await api.storage.set({ speedtest: { results, measuredAt: new Date().toISOString() } });
      await setBadge("");
      throw err;
    } finally {
      stopKeepAlive();
    }
  }

  /** Manual single-source test: same rounds and byte math, keeps other results. */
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
      const values = [];
      for (let r = 0; r < PROBE_ROUNDS; r++) {
        const res = await probeOnce(source, plan, r, PROBE_ROUND_TIMEOUT_MS);
        if (res.ok) values.push(res.speedBps);
      }
      if (values.length) {
        const sum = summarizeRounds(values);
        results[id] = compactResult({ status: "ok", speedBps: sum.median });
        lastTestAt[id] = Date.now();
      } else {
        results[id] = { status: "error", error: "超时" };
      }
      const speedtest = { results, measuredAt: new Date().toISOString() };
      await api.storage.set({ speedtest });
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
