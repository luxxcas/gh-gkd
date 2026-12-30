/*
 * GGKD probe engine (layer 2a) — self-contained, replaceable speed strategy.
 *
 * This file owns EVERYTHING about "how speed is measured": benchmark pool,
 * byte range planning, timeouts, streaming sampling, ramp detection, robust
 * aggregation, and full-sweep scheduling. It has ZERO dependency on browser
 * storage, settings, badge, menus, history, or UI. core.js only calls
 * GGKDProbe.createEngine({...}).runFullProbe() / .measureSource() and persists
 * the plain results it returns. Replacing this single file swaps the algorithm
 * without touching any other part of the extension.
 */
var GGKDProbe = (() => {
  "use strict";

  // Pool of stable public GitHub Release assets (64 / 95 / 76 / 216 MB).
  const PROBE_URLS = [
    "https://github.com/git-for-windows/git/releases/download/" +
      "v2.50.0.windows.1/PortableGit-2.50.0-64-bit.7z.exe",
    "https://github.com/KaringX/clashmi/releases/download/" +
      "v1.0.35.3002/clashmi_1.0.35.3002_macos_universal.dmg",
    "https://github.com/m2team/NanaZip/releases/download/" +
      "7.0.1935.0/NanaZip_7.0.1935.0_DebugSymbols.zip",
    "https://github.com/VSCodium/vscodium/releases/download/" +
      "1.143.17232/codium-1.143.17232-el8.x86_64.rpm"
  ];

  const PROBE_TTFB_TIMEOUT_MS = 5000;
  const PROBE_RETRY_TTFB_MS = 3000;
  const PROBE_STALL_TIMEOUT_MS = 2000;
  const PROBE_BIN_MS = 250;
  const PROBE_WARMUP_MS = 500;
  const PROBE_RAMP_MAX_MS = 1500;
  const PROBE_RAMP_CLIMB_RATIO = 1.5;
  const PROBE_SAMPLE_MIN_MS = 1500;
  const PROBE_SAMPLE_TARGET_BYTES = 1.5 * 1024 * 1024;
  const PROBE_SAMPLE_MAX_MS = 2400;
  const PROBE_SOURCE_MAX_MS = 8000;
  const PROBE_MIN_STEADY_BYTES = 128 * 1024;
  const PROBE_MIN_STEADY_MS = 120;
  const PROBE_TRIM_LOW_BINS = 1;
  const PROBE_ROUNDS = 2;
  const PROBE_ROUNDS_MAX = 3;
  const PROBE_SPREAD_RATIO = 2;
  const PROBE_OUTAGE_MIN_SOURCES = 4;
  const PROBE_TIEBREAK_RATIO = 1.2;
  const PROBE_INTER_SOURCE_PAUSE_MS = 250;
  const PROBE_RANGE_SPAN = 24 * 1024 * 1024;

  function randomProbeOffset() {
    return 1024 * 1024 + Math.floor(Math.random() * 32 * 1024 * 1024);
  }
  function probeRange(bytes, offset) {
    const start = typeof offset === "number" ? offset : randomProbeOffset();
    return "bytes=" + start + "-" + (start + bytes - 1);
  }
  function newProbePlan() {
    return {
      url: PROBE_URLS[Math.floor(Math.random() * PROBE_URLS.length)],
      offsets: Array.from({ length: PROBE_ROUNDS_MAX }, randomProbeOffset)
    };
  }

  function meanOf(values) {
    return values.reduce((s, x) => s + x, 0) / Math.max(1, values.length);
  }
  function medianOf(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  function errorText(err) {
    const msg = (err && err.message) || "";
    if (err && err.name === "AbortError") return "超时";
    if (/timeout|timed out/i.test(msg)) return "超时";
    if (/^HTTP \d+/.test(msg)) return msg;
    return "连接失败";
  }
  function sourceError(r) {
    return {
      status: "error", error: (r && r.error) || "超时",
      ttfbMs: r && r.ttfbMs !== undefined ? r.ttfbMs : null,
      steadyBytes: (r && r.steadyBytes) || 0,
      steadyMs: (r && r.steadyMs) || 0,
      totalMs: (r && r.totalMs) || 0,
      warmupMs: r && r.warmupMs,
      binsKBs: r && r.binsKBs,
      rounds: []
    };
  }
  function sampleLog(r) {
    if (r.rounds) {
      const entry = {
        speedKBs: r.status === "ok" ? Math.round(r.speedBps / 1024) : undefined,
        minKBs: r.status === "ok" ? Math.round(r.minBps / 1024) : undefined,
        maxKBs: r.status === "ok" ? Math.round(r.maxBps / 1024) : undefined,
        ttfbMs: r.ttfbMs === null || r.ttfbMs === undefined ? null : r.ttfbMs,
        totalMs: Math.round(r.totalMs || 0),
        rounds: r.rounds
      };
      if (r.binsKBs && r.binsKBs.length) entry.binsKBs = r.binsKBs;
      if (r.status !== "ok") entry.error = r.error;
      return entry;
    }
    const base = {
      ttfbMs: r.ttfbMs === null || r.ttfbMs === undefined ? null : r.ttfbMs,
      steadyMs: Math.round(r.steadyMs || 0),
      steadyKB: Math.round((r.steadyBytes || 0) / 1024),
      totalMs: Math.round(r.totalMs || 0),
      warmupMs: r.warmupMs === undefined ? undefined : r.warmupMs,
      binsKBs: r.binsKBs && r.binsKBs.length ? r.binsKBs : undefined
    };
    if (r.status === "ok") return {
      speedKBs: Math.round(r.speedBps / 1024),
      goodputKBs: r.goodputBps ? Math.round(r.goodputBps / 1024) : undefined,
      ...base
    };
    return { error: r.error, ...base };
  }
  function compactResult(result) {
    if (!result || result.status !== "ok") {
      return { status: "error", error: (result && result.error) || "连接失败" };
    }
    return {
      status: "ok", speedBps: result.speedBps,
      minBps: result.minBps, maxBps: result.maxBps
    };
  }
  function summarizeRounds(rounds, lastError) {
    if (!rounds.length) return sourceError(lastError);
    const speeds = rounds.map((x) => x.speedBps).sort((a, b) => a - b);
    return {
      status: "ok",
      speedBps: medianOf(speeds),
      minBps: speeds[0],
      maxBps: speeds[speeds.length - 1],
      rounds: rounds.map(sampleLog),
      ttfbMs: Math.round(rounds.reduce((s, x) => s + (x.ttfbMs || 0), 0) / rounds.length),
      totalMs: rounds.reduce((s, x) => s + x.totalMs, 0)
    };
  }

  /**
   * Create an engine bound to injected platform primitives. All I/O goes
   * through these dependencies, so the engine is testable in a plain VM and
   * runs identically in Firefox MV2 and Chromium MV3 service workers.
   */
  function createEngine(deps) {
    const { fetch, performance, setTimeout, clearTimeout, AbortController } = deps;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    /** One short steady-state round, cut into PROBE_BIN_MS velocity bins. */
    async function measureRound(source, plan, roundIndex, ttfbTimeoutMs) {
      const controller = new AbortController();
      const startedAt = performance.now();
      let timer = setTimeout(() => controller.abort(), ttfbTimeoutMs || PROBE_TTFB_TIMEOUT_MS);
      const armStallTimeout = () => {
        clearTimeout(timer);
        const remaining = PROBE_SOURCE_MAX_MS - (performance.now() - startedAt);
        if (remaining <= 0) controller.abort();
        else timer = setTimeout(() => controller.abort(), Math.min(remaining, PROBE_STALL_TIMEOUT_MS));
      };
      const minWarmBins = Math.round(PROBE_WARMUP_MS / PROBE_BIN_MS);
      const maxWarmBins = Math.round(PROBE_RAMP_MAX_MS / PROBE_BIN_MS);
      const maxSteadyBins = Math.round(PROBE_SAMPLE_MAX_MS / PROBE_BIN_MS);
      try {
        const response = await fetch(source.prefix + plan.url, {
          method: "GET",
          headers: {
            Range: probeRange(PROBE_RANGE_SPAN, plan.offsets[roundIndex % plan.offsets.length]),
            "Cache-Control": "no-cache"
          },
          cache: "no-store",
          signal: controller.signal
        });
        if (response.status !== 206 && !response.ok) throw new Error("HTTP " + response.status);
        if (!response.body) throw new Error("无响应数据流");

        const reader = response.body.getReader();
        let firstAt = null;
        let lastAt = null;
        let lastArmAt = 0;
        let readError = null;
        const bins = [];
        const minSteadyBins = Math.round(PROBE_SAMPLE_MIN_MS / PROBE_BIN_MS);
        try {
          while (true) {
            const { done, value } = await reader.read();
            const now = performance.now();
            if (done) break;
            const bytes = value ? value.byteLength : 0;
            if (firstAt === null) firstAt = now;
            // Re-arm the stall watchdog at most once per half-bin instead of on
            // every chunk: a fast 10 MB/s stream delivers ~160 chunks/s, and
            // 125 ms granularity is still far tighter than the 2 s stall limit.
            if (now - lastArmAt >= PROBE_BIN_MS / 2) {
              armStallTimeout();
              lastArmAt = now;
            }
            const idx = Math.floor((now - firstAt) / PROBE_BIN_MS);
            while (bins.length <= idx) bins.push(0);
            bins[idx] += bytes;
            lastAt = now;
            const steadyBinsComplete = Math.max(0, bins.length - minWarmBins - 1);
            const steadySoFar = meanOf(bins.slice(minWarmBins)) * bins.slice(minWarmBins).length;
            if ((steadyBinsComplete >= minSteadyBins && steadySoFar >= PROBE_SAMPLE_TARGET_BYTES) ||
                now - firstAt >= PROBE_RAMP_MAX_MS + PROBE_SAMPLE_MAX_MS) {
              try { await reader.cancel(); } catch (_) {}
              break;
            }
          }
        } catch (err) {
          readError = err;
        } finally {
          try { reader.releaseLock(); } catch (_) {}
        }
        const aborted = readError && readError.name === "AbortError";
        const endedAt = aborted ? performance.now() : (lastAt || firstAt || performance.now());
        const ttfbMs = firstAt === null ? null : Math.round(firstAt - startedAt);
        const totalMs = Math.round(endedAt - startedAt);

        // Adaptive ramp trim: extend past minimum warmup only on a sustained
        // climb (median >=1.5x with >=3 active bins), so a cache-hit step jump
        // is not mistaken for TCP slow start.
        let warmBins = minWarmBins;
        while (warmBins < maxWarmBins && bins.length >= warmBins + 4) {
          const early = bins.slice(0, warmBins);
          const late = bins.slice(warmBins, warmBins + 4);
          if (medianOf(late) > medianOf(early) * PROBE_RAMP_CLIMB_RATIO &&
              early.filter((x) => x === 0).length <= 1 &&
              late.filter((x) => x > 0).length >= 3) warmBins++;
          else break;
        }
        let steadyBins = bins.slice(warmBins, warmBins + maxSteadyBins);
        let steadyBytes = steadyBins.reduce((s, x) => s + x, 0);
        let steadyMs = steadyBins.length * PROBE_BIN_MS;
        // Stream cut before enough bins: count all post-first-byte data.
        if (steadyBins.length < 2 && bins.length >= 2) {
          steadyBins = bins.slice(1, 1 + maxSteadyBins);
          steadyBytes = steadyBins.reduce((s, x) => s + x, 0);
          steadyMs = steadyBins.length * PROBE_BIN_MS;
          warmBins = 1;
        }
        const steadyKB = Math.round(steadyBytes / 1024);
        const binsKBs = bins.map((b) => Math.round(b / 1024 / (PROBE_BIN_MS / 1000)));
        if (steadyMs >= PROBE_MIN_STEADY_MS && steadyBytes >= PROBE_MIN_STEADY_BYTES) {
          // Lower-trimmed mean: drop only the single worst stall bin, keep
          // high-speed cache-hit bins (Ookla peak-sustained / Cloudflare P90
          // philosophy). min/max and goodput are preserved for diagnostics and
          // hover disclosure so volatility stays visible.
          const sorted = steadyBins.slice().sort((a, b) => a - b);
          const trimmed = sorted.length >= 5 && PROBE_TRIM_LOW_BINS > 0
            ? sorted.slice(PROBE_TRIM_LOW_BINS) : sorted;
          const speedBps = meanOf(trimmed) / (PROBE_BIN_MS / 1000);
          return {
            status: "ok", speedBps, goodputBps: (steadyBytes / steadyMs) * 1000,
            steadyBytes, steadyMs, ttfbMs, totalMs, steadyKB,
            warmupMs: warmBins * PROBE_BIN_MS, binsKBs,
            truncated: !!(readError && !aborted)
          };
        }
        return {
          status: "error",
          error: aborted || firstAt === null ? "超时" : errorText(readError || new Error("样本不足")),
          steadyBytes, steadyMs, ttfbMs, totalMs, steadyKB, binsKBs
        };
      } catch (err) {
        return {
          status: "error", error: errorText(err),
          ttfbMs: null, steadyBytes: 0, steadyMs: 0, totalMs: Math.round(performance.now() - startedAt)
        };
      } finally {
        clearTimeout(timer);
      }
    }

    /** 2-3 rounds of one source, used by manual single-source tests. */
    async function measureSource(source, plan) {
      const rounds = [];
      let lastError = null;
      let r = await measureRound(source, plan, 0);
      if (r.status === "ok") rounds.push(r);
      else {
        lastError = r;
        if (r.ttfbMs === null) {
          await sleep(PROBE_INTER_SOURCE_PAUSE_MS);
          r = await measureRound(source, plan, 0, PROBE_RETRY_TTFB_MS);
          if (r.status === "ok") rounds.push(r);
          else lastError = r;
        }
      }
      if (!rounds.length) return sourceError(lastError);
      while (rounds.length < PROBE_ROUNDS) {
        await sleep(PROBE_INTER_SOURCE_PAUSE_MS);
        const extra = await measureRound(source, plan, rounds.length);
        if (extra.status === "ok") rounds.push(extra);
        else break;
      }
      const speeds = rounds.map((x) => x.speedBps);
      if (speeds.length === 2 &&
          Math.max(...speeds) > Math.min(...speeds) * PROBE_SPREAD_RATIO) {
        await sleep(PROBE_INTER_SOURCE_PAUSE_MS);
        const extra = await measureRound(source, plan, rounds.length);
        if (extra.status === "ok") rounds.push(extra);
      }
      return summarizeRounds(rounds, lastError);
    }

    /**
     * Interleaved full sweep: round 1 in visible order, round 2 in reverse
     * order to cancel upstream-queueing position bias; sources already dead in
     * round 1 are skipped in round 2; divergent sources get one extra round;
     * close top contenders get one final tie-break.
     *
     * Callbacks (both optional, may be async):
     *   onProgress({ source, index, total, phase, results })
     *     `results` is the provisional snapshot of all sources measured so far,
     *     so the UI can display live numbers instead of blank "waiting" rows.
     *   onResult(source, summary)
     * Returns { results, log, aborted } with plain serializable data only.
     */
    async function runFullProbe({ sources, plan, onProgress, onResult }) {
      const results = {};
      const log = {
        at: new Date().toISOString(),
        plan: { url: plan.url, offsets: plan.offsets },
        samples: {}, tiebreak: {}, results: {}
      };
      const roundBySource = Object.create(null);
      const errorBySource = Object.create(null);
      let zeroByteFails = 0;
      let outage = false;
      const passes = [
        { sources, roundIndex: 0 },
        { sources: sources.slice().reverse(), roundIndex: 1 }
      ];
      const provisional = () => {
        const snapshot = {};
        for (const s of sources) {
          const ok = (roundBySource[s.id] || []).filter((x) => x.status === "ok");
          const err = errorBySource[s.id];
          if (ok.length) snapshot[s.id] = compactResult(summarizeRounds(ok, err));
          else if (err) snapshot[s.id] = { status: "error", error: err.error };
        }
        return snapshot;
      };
      const report = (source, index, total, phase) =>
        onProgress ? onProgress({ source, index, total, phase, results: provisional() }) : undefined;
      await report(null, 0, sources.length, "start");

      for (const pass of passes) {
        const active = pass.roundIndex === 0 ? pass.sources : pass.sources.filter((s) =>
          !errorBySource[s.id] || (roundBySource[s.id] || []).some((x) => x.status === "ok"));
        for (let i = 0; i < active.length; i++) {
          const source = active[i];
          await report(source, i + 1, active.length, "sample");
          let r = await measureRound(source, plan, pass.roundIndex);
          if (r.status !== "ok" && r.ttfbMs === null) {
            await sleep(PROBE_INTER_SOURCE_PAUSE_MS);
            r = await measureRound(source, plan, pass.roundIndex, PROBE_RETRY_TTFB_MS);
          }
          (roundBySource[source.id] ||= []).push(r);
          if (r.status === "ok") zeroByteFails = 0;
          else {
            errorBySource[source.id] = r;
            zeroByteFails = r.ttfbMs == null ? zeroByteFails + 1 : 0;
          }
          if (i + 1 < active.length) await sleep(PROBE_INTER_SOURCE_PAUSE_MS);
        }
      }
      // Only declare a systemic outage AFTER every source had its chance and
      // none delivered a single byte. Mid-sweep early stop could kill healthy
      // sources sitting behind several cold-starting proxies.
      const anySuccess = sources.some((s) =>
        (roundBySource[s.id] || []).some((x) => x.status === "ok"));
      if (!anySuccess && zeroByteFails >= PROBE_OUTAGE_MIN_SOURCES) {
        outage = true;
        log.aborted = "outage";
      }

      if (!outage) {
        const unstable = sources.filter((s) => {
          const ok = (roundBySource[s.id] || []).filter((x) => x.status === "ok");
          return ok.length === 2 &&
            Math.max(...ok.map((x) => x.speedBps)) > Math.min(...ok.map((x) => x.speedBps)) * PROBE_SPREAD_RATIO;
        });
        for (let i = 0; i < unstable.length; i++) {
          const source = unstable[i];
          await report(source, i + 1, unstable.length, "spread");
          const r = await measureRound(source, plan, 2);
          if (r.status === "ok") roundBySource[source.id].push(r);
          else errorBySource[source.id] = r;
          if (i + 1 < unstable.length) await sleep(PROBE_INTER_SOURCE_PAUSE_MS);
        }
      }

      for (const source of sources) {
        const summary = summarizeRounds(
          (roundBySource[source.id] || []).filter((x) => x.status === "ok"),
          errorBySource[source.id]
        );
        results[source.id] = compactResult(summary);
        log.samples[source.id] = sampleLog(summary);
        if (summary.status === "ok" && onResult) await onResult(source, summary);
      }
      for (const source of sources) {
        if (!results[source.id]) results[source.id] = { status: "error", error: "超时" };
        else if (outage && results[source.id].status !== "ok") {
          results[source.id] = { status: "error", error: "网络不可用" };
        }
      }
      log.results = Object.fromEntries(Object.entries(results).map(([id, r]) =>
        [id, r.status === "ok" ? Math.round(r.speedBps / 1024) + "KB/s" : r.error]));
      return { results, log, aborted: outage };
    }

    return { measureRound, measureSource, runFullProbe, sampleLog, compactResult };
  }

  return {
    PROBE_URLS, newProbePlan, probeRange,
    PROBE_TTFB_TIMEOUT_MS, PROBE_RETRY_TTFB_MS, PROBE_STALL_TIMEOUT_MS,
    PROBE_BIN_MS, PROBE_WARMUP_MS, PROBE_RAMP_MAX_MS, PROBE_RAMP_CLIMB_RATIO,
    PROBE_SAMPLE_MIN_MS, PROBE_SAMPLE_TARGET_BYTES, PROBE_SAMPLE_MAX_MS,
    PROBE_SOURCE_MAX_MS, PROBE_MIN_STEADY_BYTES, PROBE_MIN_STEADY_MS,
    PROBE_TRIM_LOW_BINS, PROBE_ROUNDS, PROBE_ROUNDS_MAX, PROBE_SPREAD_RATIO,
    PROBE_OUTAGE_MIN_SOURCES, PROBE_TIEBREAK_RATIO,
    PROBE_INTER_SOURCE_PAUSE_MS, PROBE_RANGE_SPAN,
    createEngine
  };
})();
