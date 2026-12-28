/* Background: storage, clipboard, speed test and source management. */
(() => {
  "use strict";

  const {
    BUILTIN_SOURCES,
    PROBE_URL,
    PROBE_WARMUP_MS,
    PROBE_WINDOW_MS,
    PROBE_MAX_BYTES,
    PROBE_MIN_BYTES,
    PROBE_ROUNDS_MAX,
    PROBE_ROUND_TIMEOUT_MS,
    PROBE_TIMEOUT_MS,
    PROBE_RANGE_SPAN,
    probeRange,
    summarizeRounds,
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

      /** One short steady-state round on a fresh random Range. */
    async function measureRound(source, signal) {
      const response = await fetch(source.prefix + PROBE_URL, {
        method: "GET",
        headers: { Range: probeRange(PROBE_RANGE_SPAN) },
        cache: "no-store",
        signal
      });
      if (response.status !== 206 && !response.ok) throw new Error("HTTP " + response.status);
      if (!response.body) throw new Error("无响应数据流");

      const reader = response.body.getReader();
      let firstAt = null;
      let warmupDoneAt = null;
      let warmupBytes = 0;
      let measuredBytes = 0;
      let endedAt = 0;
      let readError = null;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const now = performance.now();
          if (firstAt === null) firstAt = now;
          endedAt = now;
          if (warmupDoneAt === null) {
            warmupBytes += value.byteLength;
            if (now - firstAt >= PROBE_WARMUP_MS || warmupBytes >= 128 * 1024) warmupDoneAt = now;
            continue;
          }
          if (now - warmupDoneAt >= PROBE_WINDOW_MS && measuredBytes >= PROBE_MIN_BYTES) {
            endedAt = warmupDoneAt + PROBE_WINDOW_MS;
            await reader.cancel();
            break;
          }
          measuredBytes += value.byteLength;
          if (measuredBytes >= PROBE_MAX_BYTES) {
            await reader.cancel();
            break;
          }
        }
      } catch (err) {
        readError = err;
      } finally {
        try { reader.releaseLock(); } catch (_) {}
      }
      if (warmupDoneAt !== null && measuredBytes >= PROBE_MIN_BYTES) {
        const elapsedMs = Math.max(1, endedAt - warmupDoneAt);
        return { speedBps: (measuredBytes / elapsedMs) * 1000, bytes: measuredBytes, durationMs: Math.round(elapsedMs) };
      }
      if (firstAt !== null && warmupBytes + measuredBytes >= PROBE_MIN_BYTES) {
        const end = readError && readError.name === "AbortError" ? performance.now() : endedAt;
        const elapsedMs = Math.max(1, end - firstAt);
        const bytes = warmupBytes + measuredBytes;
        return { speedBps: (bytes / elapsedMs) * 1000, bytes, durationMs: Math.round(elapsedMs) };
      }
      throw readError || new Error("样本不足");
    }

    /** Serial short rounds with early convergence; median resists jitter and stalls. */
    async function measureSource(source) {
      const budgetEnd = performance.now() + PROBE_TIMEOUT_MS;
      const rounds = [];
      let lastError = null;
      for (let i = 0; i < PROBE_ROUNDS_MAX; i++) {
        const remaining = budgetEnd - performance.now();
        if (remaining <= 500) break;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(PROBE_ROUND_TIMEOUT_MS, remaining));
        try {
          rounds.push(await measureRound(source, controller.signal));
          const summary = summarizeRounds(rounds.map((r) => r.speedBps));
          if (summary && summary.converged) break;
        } catch (err) {
          lastError = err;
        } finally {
          clearTimeout(timer);
        }
      }
      const summary = summarizeRounds(rounds.map((r) => r.speedBps));
      if (!summary) return { status: "error", error: errorText(lastError) };
      return {
        status: "ok",
        speedBps: summary.median,
        bytes: rounds.reduce((sum, r) => sum + r.bytes, 0),
        durationMs: Math.round(rounds.reduce((sum, r) => sum + r.durationMs, 0)),
        rounds: rounds.length,
        spread: Number(summary.spread.toFixed(2)),
        approximate: rounds.length === 1
      };
    }

async function runSpeedTest() {
    if (testing) return { running: true };
    testing = true;
    const state = await getState();
    const sources = state.settings.sources;
    try {
      const results = {};
      for (let i = 0; i < sources.length; i++) {
        const source = sources[i];
        await setBadge((i + 1) + "/" + sources.length);
        browser.runtime.sendMessage({
          type: "SPEEDTEST_PROGRESS",
          index: i + 1,
          total: sources.length,
          id: source.id
        }).catch(() => {});
        results[source.id] = await measureSource(source);
        browser.runtime.sendMessage({
          type: "SPEEDTEST_RESULT",
          id: source.id,
          result: results[source.id]
        }).catch(() => {});
      }
      const speedtest = { results, measuredAt: new Date().toISOString(), probeUrl: PROBE_URL };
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
        return runSpeedTest();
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
