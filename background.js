/* Background: storage, clipboard, speed test and source management. */
(() => {
  "use strict";

  const {
    BUILTIN_SOURCES,
    PROBE_URL,
    PROBE_LIGHT_BYTES,
    PROBE_SAMPLE_TARGET,
    PROBE_ROUNDS,
    PROBE_TIMEOUT_MS,
    probeRange,
    defaultSettings,
    normalizeSettings,
    normalizeSource,
    pickBestSource,
    buildAcceleratedUrl,
    detectGithubDownload
  } = GHAccel;

  const HISTORY_LIMIT = 8;
  let testing = false;
  let badgeTimer = null;

  async function getState() {
    const s = await browser.storage.local.get({
      settings: defaultSettings(),
      speedtest: null,
      history: []
    });
    return { ...s, settings: normalizeSettings(s.settings, s.speedtest), testing };
  }

  function broadcastSettings(settings) {
    browser.runtime.sendMessage({ type: "SETTINGS_CHANGED", settings }).catch(() => {});
  }

  async function saveSettings(settings, speedtest) {
    const normalized = normalizeSettings(settings, speedtest);
    await browser.storage.local.set({ settings: normalized });
    broadcastSettings(normalized);
    return normalized;
  }

  async function setBadge(text, clearAfterMs) {
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = null;
    try {
      await browser.browserAction.setBadgeText({ text });
      if (text) await browser.browserAction.setBadgeBackgroundColor({ color: "#2F81F7" });
      if (text && clearAfterMs) {
        badgeTimer = setTimeout(() => {
          browser.browserAction.setBadgeText({ text: "" }).catch(() => {});
          badgeTimer = null;
        }, clearAfterMs);
      }
    } catch (_) {}
  }

  async function writeClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  async function pushHistory(entry) {
    const { history } = await browser.storage.local.get({ history: [] });
    await browser.storage.local.set({ history: [entry, ...(history || [])].slice(0, HISTORY_LIMIT) });
  }

  function errorText(err) {
    return err && err.name === "AbortError" ? "超时" : (err && err.message) || "连接失败";
  }

  /** Read a Range slice and stop as soon as the sample target is reached. */
  async function readSlice(source, bytes, signal) {
    const start = performance.now();
    const response = await fetch(source.prefix + PROBE_URL, {
      method: "GET",
      headers: { Range: probeRange(bytes) },
      cache: "no-store",
      signal
    });
    if (response.status !== 206 && !response.ok) throw new Error("HTTP " + response.status);
    if (!response.body) throw new Error("无响应数据流");

    const reader = response.body.getReader();
    let firstAt = null;
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (firstAt === null) firstAt = performance.now();
        total += value.byteLength;
        if (total >= bytes) {
          await reader.cancel();
          break;
        }
      }
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }
    const end = performance.now();
    return {
      bytes: total,
      latencyMs: (firstAt === null ? start : firstAt) - start,
      durationMs: end - start,
      speedBps: (total / Math.max(1, end - (firstAt === null ? start : firstAt))) * 1000
    };
  }

  /** Sources run serially so they do not compete for bandwidth during measurement. */
  async function measureSource(source, mode) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      if (mode === "light") {
        const r = await readSlice(source, PROBE_LIGHT_BYTES, controller.signal);
        if (!r.bytes) throw new Error("无有效数据");
        return {
          status: "ok",
          mode: "light",
          latencyMs: r.latencyMs,
          durationMs: r.durationMs,
          bytes: r.bytes
        };
      }
      const rounds = [];
      for (let i = 0; i < PROBE_ROUNDS; i++) {
        try {
          const r = await readSlice(source, PROBE_SAMPLE_TARGET, controller.signal);
          if (r.bytes >= 512 * 1024) rounds.push(r);
        } catch (err) {
          if (controller.signal.aborted) throw err;
        }
      }
      if (!rounds.length) throw new Error("样本不足");
      rounds.sort((a, b) => a.speedBps - b.speedBps);
      const median = rounds[Math.floor(rounds.length / 2)];
      return {
        status: "ok",
        mode: "throughput",
        speedBps: median.speedBps,
        latencyMs: rounds.reduce((sum, r) => sum + r.latencyMs, 0) / rounds.length,
        durationMs: rounds.reduce((sum, r) => sum + r.durationMs, 0),
        bytes: median.bytes,
        rounds: rounds.length
      };
    } catch (err) {
      return { status: "error", mode, error: errorText(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  async function runSpeedTest(mode) {
    if (testing) return { running: true };
    testing = true;
    const testMode = mode === "throughput" ? "throughput" : "light";
    await setBadge("…");
    const state = await getState();
    try {
      const results = {};
      for (const source of state.settings.sources) {
        results[source.id] = await measureSource(source, testMode);
      }
      const speedtest = { mode: testMode, results, measuredAt: new Date().toISOString(), probeUrl: PROBE_URL };
      await browser.storage.local.set({ speedtest });
      const bestId = pickBestSource(state.settings.sources, speedtest);
      const settings = bestId
        ? await saveSettings({ ...state.settings, selectedId: bestId }, speedtest)
        : state.settings;
      testing = false;
      await setBadge("✓", 1500);
      return { speedtest, settings };
    } catch (err) {
      testing = false;
      await setBadge("");
      throw err;
    }
  }

  async function convertLink(url, sourceId) {
    const state = await getState();
    if (!state.settings.enabled) return { ok: false, reason: "disabled" };
    const id = sourceId || state.settings.selectedId;
    const source = state.settings.sources.find((s) => s.id === id);
    if (!source) return { ok: false, reason: "no-source" };
    const acceleratedUrl = buildAcceleratedUrl(url, { ...state.settings, selectedId: id });
    if (!acceleratedUrl) return { ok: false, reason: "no-source" };
    const copied = await writeClipboard(acceleratedUrl);
    await pushHistory({ originalUrl: url, acceleratedUrl, sourceId: id, at: new Date().toISOString() });
    await setBadge("✓", 1500);
    return { ok: true, copied, acceleratedUrl, sourceId: id };
  }

  browser.runtime.onMessage.addListener(async (message) => {
    if (!message || typeof message.type !== "string") return undefined;
    switch (message.type) {
      case "GET_SETTINGS": {
        const { settings } = await getState();
        return settings;
      }
      case "GET_STATE":
        return getState();
      case "UPDATE_SETTINGS": {
        const state = await getState();
        return saveSettings({ ...state.settings, ...message.patch }, state.speedtest);
      }
      case "ADD_SOURCE": {
        const source = normalizeSource(message.input);
        if (!source) return { ok: false, error: "请填 https:// 域名或前缀" };
        const state = await getState();
        if (state.settings.sources.some((s) => s.id === source.id)) {
          return { ok: false, error: "该源已存在" };
        }
        const settings = await saveSettings({ ...state.settings, sources: [...state.settings.sources, source] }, state.speedtest);
        return { ok: true, settings, id: source.id };
      }
      case "DELETE_SOURCE": {
        const state = await getState();
        if (state.settings.sources.length <= 1) return { ok: false, error: "至少保留一个源" };
        const sources = state.settings.sources.filter((s) => s.id !== message.id);
        if (sources.length === state.settings.sources.length) return { ok: false, error: "源不存在" };
        return { ok: true, settings: await saveSettings({ ...state.settings, sources }, state.speedtest) };
      }
      case "RESTORE_BUILTINS": {
        const state = await getState();
        const existing = new Set(state.settings.sources.map((s) => s.id));
        const missing = BUILTIN_SOURCES.filter((s) => !existing.has(s.id));
        if (!missing.length) return { ok: true, settings: state.settings };
        return {
          ok: true,
          settings: await saveSettings(
            { ...state.settings, sources: [...state.settings.sources, ...missing] },
            state.speedtest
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
        return runSpeedTest(message.mode);
      case "NOTIFY_CONVERTED":
        await pushHistory({
          originalUrl: message.originalUrl,
          acceleratedUrl: message.acceleratedUrl,
          sourceId: message.sourceId,
          at: new Date().toISOString()
        });
        await setBadge("✓", 1500);
        return { ok: true };
      case "RECORD_COPY":
        return convertLink(message.url, message.sourceId);
      case "COPY_TEXT":
        return writeClipboard(message.text || "");
      case "CLEAR_HISTORY":
        await browser.storage.local.set({ history: [] });
        return { ok: true };
      default:
        return undefined;
    }
  });

  if (browser.menus && browser.menus.create) {
    browser.menus.create({
      id: "copy-gh-accelerated-link",
      title: "复制 GitHub 加速链接",
      contexts: ["link", "selection"]
    });
    browser.menus.onClicked.addListener(async (info) => {
      let url = info.linkUrl || (info.selectionText && info.selectionText.trim());
      if (!url) return;
      if (!/^https?:\/\//i.test(url)) url = "https://" + url;
      const detected = detectGithubDownload(url, "https://github.com/", false);
      if (!detected) return setBadge("!", 1500);
      await convertLink(detected.href);
    });
  }
})();
