/*
 * Pure logic layer shared by background, content and UI scripts (no browser APIs).
 * Owns source trust policy, settings migration, GitHub link detection/conversion,
 * probe parameters and formatting. Safe to unit-test in a plain JS VM.
 */
var GHAccel = (() => {
  "use strict";

  const DIRECT_SOURCE = {
    id: "github.com",
    prefix: "",
    note: "GitHub 官方直链（不加速）",
    builtin: true,
    direct: true
  };

  // 9 curated free public accelerators + GitHub direct baseline:
  //   7 GH-Proxy official nodes (transparent official service) + 2 well-known
  //   free public-welfare proxies clearly labeled as such, never as official.
  const BUILTIN_SOURCES = [
    { id: "cdn.gh-proxy.org", prefix: "https://cdn.gh-proxy.org/", note: "GH-Proxy 官方 · Fastly CDN", builtin: true },
    { id: "v4.gh-proxy.org", prefix: "https://v4.gh-proxy.org/", note: "GH-Proxy 官方 · Cloudflare v4", builtin: true },
    { id: "hk.gh-proxy.org", prefix: "https://hk.gh-proxy.org/", note: "GH-Proxy 官方 · 香港优化", builtin: true },
    { id: "axisnow.gh-proxy.org", prefix: "https://axisnow.gh-proxy.org/", note: "GH-Proxy 官方 · AxisNow", builtin: true },
    { id: "edgeone.gh-proxy.org", prefix: "https://edgeone.gh-proxy.org/", note: "GH-Proxy 官方 · EdgeOne", builtin: true },
    { id: "gh-proxy.org", prefix: "https://gh-proxy.org/", note: "GH-Proxy 官方 · 主节点", builtin: true },
    { id: "v6.gh-proxy.org", prefix: "https://v6.gh-proxy.org/", note: "GH-Proxy 官方 · v6 节点", builtin: true },
    { id: "ghproxy.net", prefix: "https://ghproxy.net/", note: "老牌公益代理（非官方）", builtin: true },
    { id: "gh.mili.one", prefix: "https://gh.mili.one/", note: "社区公益代理（非官方）", builtin: true },
    { ...DIRECT_SOURCE }
  ];

  // Sources introduced in schema 2 -> 3; appended once without reviving deleted builtins.
  const ADDED_IN_SCHEMA_3 = ["axisnow.gh-proxy.org", "v6.gh-proxy.org"];
  // schema 3 -> 4 removes previously bundled community proxies from built-ins.
  const REMOVED_IN_SCHEMA_4 = ["proxy.gitwarp.com", "api.gitproxy.dev"];
  // schema 4 -> 5 adds two clearly labeled free public-welfare proxies.
  const ADDED_IN_SCHEMA_5 = ["ghproxy.net", "gh.mili.one"];

  const ACTIONS = ["open-copy", "open", "copy"];

  // Pool of stable public GitHub Release assets (64 / 95 / 76 / 216 MB).
  // One is chosen at random per test run and shared by every source, so no single
  // URL gets permanently cached by proxies and cross-source comparison stays fair.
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
  const PROBE_URL = PROBE_URLS[0];
  // Smart adaptive speedtest: separate the cheap parallelizable question
  // ("can I connect?") from the expensive serial one ("how fast is it?"):
  //   Stage 0 (ping):  parallel <=1 KB reachability check for all sources (~1.8 s),
  //                    never used for speed ranking so parallelism cannot bias it.
  //   Stage 1 (screen): serial equal-budget adaptive window on reachable sources
  //                    (stop at >=500 ms AND >=256 KB, cap 1200 ms / 1 MB).
  //   Stage 2 (verify): failed sources get a cheap parallel re-ping and, if back,
  //                    a deep 7 s budget equal to manual single-source test; close
  //                    top contenders get one confirmation round.
  //   Degraded guard: >=half failed skips winner confirmation and shortens retries.
  const PROBE_PING_BYTES = 1024;
  const PROBE_PING_TIMEOUT_MS = 1800;
  const PROBE_PING_DEGRADED_MS = 1200;
  const PROBE_WARMUP_MS = 150;
  const PROBE_MIN_WINDOW_MS = 500;
  const PROBE_MAX_WINDOW_MS = 1200;
  const PROBE_TARGET_BYTES = 256 * 1024;
  const PROBE_MAX_BYTES = 1024 * 1024;
  const PROBE_MIN_BYTES = 32 * 1024;
  const PROBE_ROUNDS_MAX = 4;
  const PROBE_CONVERGE_RATIO = 1.6;
  const PROBE_SCREEN_TIMEOUT_MS = 2500;
  const PROBE_RETRY_TIMEOUT_MS = 7000;
  const PROBE_DEGRADED_RETRY_MS = 4500;
  const PROBE_TIMEOUT_MS = PROBE_RETRY_TIMEOUT_MS; // manual single-source budget
  const PROBE_RETRY_TOTAL_MS = 18000;
  const PROBE_TOTAL_BUDGET_MS = 40000;
  const PROBE_RANGE_SPAN = 8 * 1024 * 1024;

  // Cold random offset for every round, shared across all sources in one test run.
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

  const GITHUB_DOWNLOAD_HOSTS = new Set([
    "codeload.github.com",
    "objects.githubusercontent.com",
    "raw.githubusercontent.com",
    "gist.githubusercontent.com",
    "media.githubusercontent.com"
  ]);
  const RELEASE_ASSET = /^\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/.+/;
  const ARCHIVE = /^\/[^/]+\/[^/]+\/archive\/(refs\/(tags|heads)\/)?[^/]+\.(zip|tar\.gz|tgz|tar\.bz2|tar)$/;
  const GIST_DOWNLOAD = /^\/[^/]+\/[^/]+\/download(\/|$)/;
  const BINARY_EXT = /\.(zip|7z|rar|tar|gz|tgz|bz2|xz|exe|msi|dmg|pkg|deb|rpm|apk|ipa|iso|img|bin|jar|dll|so|pdf|mp4|mkv|whl)$/i;

  function defaultSettings() {
    return {
      enabled: true,
      action: "open-copy",
      selectedId: BUILTIN_SOURCES[0].id,
      sources: BUILTIN_SOURCES.map((s) => ({ ...s })),
      sortMode: "speed",
      theme: "light",
      schema: 5
    };
  }

  function isValidHost(host) {
    if (host === "localhost") return true;
    const parts = host.split(":");
    if (parts.length > 2) return false;
    const name = parts[0];
    if (parts.length === 2) {
      const port = Number(parts[1]);
      if (!/^\d{1,5}$/.test(parts[1]) || port < 1 || port > 65535) return false;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) {
      return name.split(".").every((n) => Number(n) <= 255);
    }
    const labels = name.split(".");
    if (labels.length < 2 || !/^[a-z]{2,63}$/.test(labels[labels.length - 1])) return false;
    return labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
  }

  function normalizeSource(raw, noteOverride) {
    if (!raw) return null;
    if (typeof raw === "object" && raw.direct === true && raw.id === DIRECT_SOURCE.id) {
      return { ...DIRECT_SOURCE };
    }
    const text = (typeof raw === "string" ? raw : raw.prefix || raw.id || "").trim();
    if (!text) return null;
    const candidate = /^https?:\/\//i.test(text) ? text : "https://" + text;
    let url;
    try {
      url = new URL(candidate);
    } catch (_) {
      return null;
    }
    if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
      return null;
    }
    const host = url.host.toLowerCase();
    if (!isValidHost(host)) return null;
    if (host === "github.com" || host.endsWith(".github.com") || host.endsWith(".githubusercontent.com")) {
      return null;
    }
    const isBuiltin = BUILTIN_SOURCES.some((s) => s.id === host);
    const customNote = typeof noteOverride === "string" ? noteOverride.trim()
      : (typeof raw === "object" && typeof raw.note === "string" ? raw.note.trim() : "");
    const builtinNote = (BUILTIN_SOURCES.find((s) => s.id === host) || {}).note || "自定义源";
    return {
      id: host,
      prefix: "https://" + host + "/",
      note: (customNote || builtinNote).slice(0, 40),
      builtin: isBuiltin
    };
  }

  /** Strict canonical input format: https://<host>/ — one format only, no guessing. */
  function validateSourceInput(text) {
    const raw = String(text || "").trim();
    const example = "示例：https://my-proxy.example.com/";
    if (!raw) return { ok: false, error: "请输入 https://域名/，" + example };
    if (/\s/.test(raw)) return { ok: false, error: "地址不能包含空格，" + example };
    if (/^http:\/\//i.test(raw)) return { ok: false, error: "只支持 https://，请以 https:// 开头、以 / 结尾" };
    if (!/^https:\/\//i.test(raw)) return { ok: false, error: "必须以 https:// 开头，" + example };
    if (!raw.endsWith("/")) return { ok: false, error: "末尾必须加 /，" + example };
    let url;
    try { url = new URL(raw); } catch (_) {
      return { ok: false, error: "地址格式不对，" + example };
    }
    if (url.protocol !== "https:" || url.username || url.password) {
      return { ok: false, error: "地址不能含账号密码，" + example };
    }
    if (url.search || url.hash) return { ok: false, error: "不要带参数，" + example };
    const body = raw.slice(8, -1);
    if (body.includes("/")) return { ok: false, error: "只填根地址，https://域名/ 后不要加路径" };
    // URL parser treats pure numbers like "12345" as IPv4 shorthand; reject them.
    if (/^\d+$/.test(body)) return { ok: false, error: "域名格式不对，需含有效后缀，" + example };
    const host = url.host.toLowerCase();
    if (!isValidHost(host)) return { ok: false, error: "域名格式不对，" + example };
    if (host === "github.com" || host.endsWith(".github.com") || host.endsWith(".githubusercontent.com")) {
      return { ok: false, error: "不能添加 GitHub 官方域名，可直接选内置的「GitHub 官方直链」" };
    }
    return { ok: true, source: normalizeSource(raw, "") };
  }

  /** Normalize settings and migrate v1 multi-select / strategy into a single selectedId. */
  function normalizeSettings(raw, speedtest) {
    const base = defaultSettings();
    if (!raw || typeof raw !== "object") return base;

    let sources = base.sources;
    if (Array.isArray(raw.sources)) {
      const seen = new Set();
      const parsed = raw.sources.map(normalizeSource).filter((s) => {
        if (!s || seen.has(s.id)) return false;
        seen.add(s.id);
        return true;
      });
      if (parsed.length) sources = parsed;
      // One-time migrations: direct-link option (v2), then four extra sources (v3).
      // Only newly introduced ids are appended so prior user deletions stay deleted.
      if (!raw.schema || raw.schema < 2) {
        if (!sources.some((s) => s.direct)) sources.push({ ...DIRECT_SOURCE });
      }
      if (!raw.schema || raw.schema < 3) {
        const existing = new Set(sources.map((s) => s.id));
        for (const id of ADDED_IN_SCHEMA_3) {
          if (!existing.has(id)) {
            const builtin = BUILTIN_SOURCES.find((s) => s.id === id);
            if (builtin) sources.push({ ...builtin });
          }
        }
      }
      if (!raw.schema || raw.schema < 4) {
        sources = sources.filter((s) => !REMOVED_IN_SCHEMA_4.includes(s.id));
      }
      if (!raw.schema || raw.schema < 5) {
        const existing = new Set(sources.map((s) => s.id));
        for (const id of ADDED_IN_SCHEMA_5) {
          if (!existing.has(id)) {
            const builtin = BUILTIN_SOURCES.find((s) => s.id === id);
            if (builtin) sources.push({ ...builtin });
          }
        }
      }
    }

    let selectedId = typeof raw.selectedId === "string" ? raw.selectedId : "";
    if (!selectedId && Array.isArray(raw.selected) && raw.selected.length) {
      const candidates = raw.selected.filter((id) => sources.some((s) => s.id === id));
      const results = (speedtest && speedtest.results) || {};
      const measured = candidates
        .map((id) => ({ id, r: results[id] }))
        .filter((x) => x.r && x.r.status === "ok" && x.r.speedBps > 0)
        .sort((a, b) => b.r.speedBps - a.r.speedBps);
      selectedId = raw.strategy === "order" ? candidates[0] : (measured[0] && measured[0].id) || candidates[0] || "";
    }
    if (!sources.some((s) => s.id === selectedId)) selectedId = sources[0].id;

    // v1 "open" always copied too; preserve that behavior after upgrade.
    let action = raw.action === "open" ? "open-copy" : raw.action;
    if (!ACTIONS.includes(action)) action = base.action;

    return {
      enabled: raw.enabled !== false,
      action,
      selectedId,
      sources,
      sortMode: raw.sortMode === "manual" ? "manual" : "speed",
      theme: raw.theme === "dark" ? "dark" : "light",
      schema: 5
    };
  }

  /** Robust median + convergence check for independent short measurement rounds. */
  function summarizeRounds(speeds) {
    if (!speeds || !speeds.length) return null;
    const sorted = speeds.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    // Proper median (mean of two middle samples when even) avoids the upward bias
    // of picking sorted[len/2] on two rounds.
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    return {
      median,
      spread: sorted[sorted.length - 1] / Math.max(1, sorted[0]),
      converged: sorted.length >= 2 && sorted[sorted.length - 1] / Math.max(1, sorted[0]) <= PROBE_CONVERGE_RATIO
    };
  }

  function isUsable(result) {
    return !!(result && result.status === "ok" && result.speedBps > 0);
  }

  /** Rank by measured throughput (desc). */
  function rankSources(sources, speedtest) {
    const results = (speedtest && speedtest.results) || {};
    return sources.slice().sort((a, b) => {
      const ra = results[a.id];
      const rb = results[b.id];
      const okA = isUsable(ra);
      const okB = isUsable(rb);
      if (okA && okB) return rb.speedBps - ra.speedBps;
      return okA ? -1 : okB ? 1 : 0;
    });
  }

  function sortSources(sources, speedtest, sortMode) {
    return sortMode === "speed" ? rankSources(sources, speedtest) : sources.slice();
  }

  function pickBestSource(sources, speedtest) {
    const ranked = rankSources(sources, speedtest);
    const results = (speedtest && speedtest.results) || {};
    return ranked[0] && isUsable(results[ranked[0].id]) ? ranked[0].id : null;
  }

  function detectGithubDownload(href, baseHref, hasDownloadAttr) {
    if (!href) return null;
    const trimmed = String(href).trim();
    if (!trimmed || /^(javascript|data|mailto|about|blob):/i.test(trimmed)) return null;
    let url;
    try {
      url = new URL(trimmed, baseHref || "https://github.com/");
    } catch (_) {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;

    const host = url.hostname.toLowerCase();
    const path = url.pathname;
    if (host === "codeload.github.com") return url;
    if (GITHUB_DOWNLOAD_HOSTS.has(host)) {
      if (host === "raw.githubusercontent.com" || host === "gist.githubusercontent.com") {
        return hasDownloadAttr || /[?&]download(=|&|$)/i.test(url.search) || BINARY_EXT.test(path) ? url : null;
      }
      if (host === "media.githubusercontent.com" && !hasDownloadAttr && !BINARY_EXT.test(path)) return null;
      return url;
    }
    if (host === "github.com") {
      if (RELEASE_ASSET.test(path) || ARCHIVE.test(path) || GIST_DOWNLOAD.test(path)) return url;
      return hasDownloadAttr && BINARY_EXT.test(path) ? url : null;
    }
    if (host === "gist.github.com" && GIST_DOWNLOAD.test(path)) return url;
    return null;
  }

  function buildAcceleratedUrl(originalUrl, settings) {
    const source = (settings.sources || []).find((s) => s.id === settings.selectedId);
    if (!source) return null;
    return source.direct ? originalUrl : source.prefix + originalUrl;
  }

  function formatSpeed(bps) {
    if (!bps || bps <= 0) return "--";
    return bps >= 1024 * 1024
      ? (bps / (1024 * 1024)).toFixed(2) + " MB/s"
      : (bps / 1024).toFixed(0) + " KB/s";
  }

  function formatTime(iso) {
    if (!iso) return "尚未测速";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "尚未测速";
    const pad = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function fileNameFromUrl(url) {
    try {
      const path = new URL(url).pathname;
      return decodeURIComponent(path.split("/").filter(Boolean).pop() || "") || url;
    } catch (_) {
      return url;
    }
  }

  return {
    BUILTIN_SOURCES,
    DIRECT_SOURCE,
    ACTIONS,
    PROBE_URL,
    PROBE_URLS,
    randomProbeOffset,
    newProbePlan,
    PROBE_PING_BYTES,
    PROBE_PING_TIMEOUT_MS,
    PROBE_PING_DEGRADED_MS,
    PROBE_WARMUP_MS,
    PROBE_MIN_WINDOW_MS,
    PROBE_MAX_WINDOW_MS,
    PROBE_TARGET_BYTES,
    PROBE_MAX_BYTES,
    PROBE_MIN_BYTES,
    PROBE_ROUNDS_MAX,
    PROBE_CONVERGE_RATIO,
    PROBE_SCREEN_TIMEOUT_MS,
    PROBE_RETRY_TIMEOUT_MS,
    PROBE_DEGRADED_RETRY_MS,
    PROBE_TIMEOUT_MS,
    PROBE_RETRY_TOTAL_MS,
    PROBE_TOTAL_BUDGET_MS,
    PROBE_RANGE_SPAN,
    probeRange,
    summarizeRounds,
    defaultSettings,
    normalizeSource,
    validateSourceInput,
    normalizeSettings,
    sortSources,
    pickBestSource,
    isUsable,
    detectGithubDownload,
    buildAcceleratedUrl,
    formatSpeed,
    formatTime,
    fileNameFromUrl
  };
})();
