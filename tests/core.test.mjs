import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const ctx = { URL, Set, Map, Math, Date, String, Array, isFinite, decodeURIComponent };
vm.runInNewContext(fs.readFileSync(path.join(root, "common.js"), "utf8"), ctx);
const A = ctx.GHAccel;
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), ctx);
const P = ctx.GGKDProbe;

const detect = (href, base = "https://example.com/page", download = false) =>
  A.detectGithubDownload(href, base, download);

// Download detection
assert.ok(detect("https://github.com/git-for-windows/git/releases/download/v2.50.0/PortableGit.exe"));
assert.ok(detect("/owner/repo/releases/download/v1.0/app.zip", "https://github.com/owner/repo/releases"));
assert.ok(detect("https://github.com/owner/repo/archive/refs/tags/v1.0.zip"));
assert.ok(detect("https://github.com/owner/repo/archive/refs/heads/main.tar.gz"));
assert.ok(detect("https://codeload.github.com/owner/repo/zip/refs/heads/main"));
assert.ok(detect("https://objects.githubusercontent.com/github-production-release-asset/foo?download=1"));
assert.ok(detect("https://raw.githubusercontent.com/owner/repo/main/setup.exe", "https://example.com", true));
assert.ok(detect("https://gist.github.com/user/123/download"));
assert.equal(detect("https://github.com/owner/repo"), null);
assert.equal(detect("https://github.com/owner/repo/releases/tag/v1.0"), null);
assert.equal(detect("https://example.com/app.zip"), null);
assert.equal(detect("https://raw.githubusercontent.com/owner/repo/main/README.md"), null);
assert.equal(detect("https://hk.gh-proxy.org/https://github.com/owner/repo/releases/download/v1/app.zip"), null);
assert.equal(detect("javascript:void(0)"), null);

// Source normalization
assert.deepEqual(A.normalizeSource("my-proxy.example.com").prefix, "https://my-proxy.example.com/");
assert.equal(A.normalizeSource("HTTPS://My-Proxy.Example.COM/").id, "my-proxy.example.com");
assert.equal(A.normalizeSource("https://my-proxy.example.com:8443/").id, "my-proxy.example.com:8443");
assert.equal(A.normalizeSource("http://my-proxy.example.com/"), null);
assert.equal(A.normalizeSource("https://my-proxy.example.com/path"), null);
assert.equal(A.normalizeSource("https://my-proxy.example.com/?a=1"), null);
assert.equal(A.normalizeSource("https://github.com/"), null);
assert.equal(A.normalizeSource("https://raw.githubusercontent.com/"), null);
assert.equal(A.normalizeSource("not a domain"), null);
assert.equal(A.normalizeSource("my-proxy.example.com").note, "自定义源");
assert.equal(A.normalizeSource("my-proxy.example.com", "我的备用节点").note, "我的备用节点");
// Strict single input format: https://<host>/
assert.equal(A.validateSourceInput("https://my-proxy.example.com/").ok, true);
assert.equal(A.validateSourceInput("https://my-proxy.example.com").error.includes("末尾必须加 /"), true);
assert.equal(A.validateSourceInput("my-proxy.example.com").error.includes("https:// 开头"), true);
assert.equal(A.validateSourceInput("https://my-proxy.example.com/path/").error.includes("路径"), true);
assert.equal(A.validateSourceInput("https://gh-proxy.org/https://github.com/a/b").error.includes("末尾必须加 /"), true);
assert.equal(A.validateSourceInput("https://gh-proxy.org/https://github.com/a/b/").error.includes("路径"), true);
assert.equal(A.validateSourceInput("https://github.com/").error.includes("GitHub 官方域名"), true);
assert.equal(A.validateSourceInput("http://my-proxy.example.com/").error.includes("https://"), true);
assert.equal(A.validateSourceInput("https://bad host/").error.includes("空格"), true);
assert.equal(A.validateSourceInput("https://asdf/").ok, false);
assert.equal(A.validateSourceInput("https://12345/").ok, false);
assert.equal(A.validateSourceInput("https://foo..bar.com/").ok, false);
assert.equal(A.validateSourceInput("https://-bad.com/").ok, false);
assert.equal(A.validateSourceInput("https://999.999.999.999/").ok, false);
assert.equal(A.validateSourceInput("https://my-proxy.example.com:8443/").ok, true);

// Default settings & URL conversion
const def = A.defaultSettings();
assert.equal(def.action, "open-copy");
assert.equal(def.selectedId, "cdn.gh-proxy.org");
assert.equal(def.sources.length, 10);
assert.equal(def.sortMode, "speed");
assert.equal(def.sources.filter((s) => s.direct).length, 1);
assert.equal(def.sources.filter((s) => s.builtin && !s.direct).length, 9);
assert.ok(def.sources.some((s) => s.id === "ghproxy.net"));
assert.ok(def.sources.some((s) => s.id === "gh.mili.one"));
assert.equal(def.schema, 5);
const oldDefaultSort = A.normalizeSettings({ sortMode: "manual" });
assert.equal(oldDefaultSort.sortMode, "manual");
const original = "https://github.com/owner/repo/releases/download/v1/app.zip";
assert.equal(A.buildAcceleratedUrl(original, def), "https://cdn.gh-proxy.org/" + original);
assert.equal(A.buildAcceleratedUrl(original, { ...def, selectedId: "cdn.gh-proxy.org" }), "https://cdn.gh-proxy.org/" + original);
assert.equal(A.buildAcceleratedUrl(original, { ...def, selectedId: "github.com" }), original);
assert.equal(A.buildAcceleratedUrl(original, { ...def, selectedId: "missing" }), null);
assert.equal(A.normalizeSource("github.com"), null);
assert.equal(A.normalizeSource({ id: "github.com", direct: true }).direct, true);
// Old settings migrate once to direct + 4 new builtins, then deletions stick.
const schemaMigrated = A.normalizeSettings({ sources: [{ prefix: "https://my-proxy.example.com/" }] });
assert.equal(schemaMigrated.sources.filter((s) => s.direct).length, 1);
assert.ok(schemaMigrated.sources.some((s) => s.id === "axisnow.gh-proxy.org"));
assert.equal(schemaMigrated.schema, 5);
assert.ok(schemaMigrated.sources.some((s) => s.id === "ghproxy.net"));
assert.ok(schemaMigrated.sources.some((s) => s.id === "gh.mili.one"));
const schema4 = A.normalizeSettings({
  schema: 3,
  sources: [
    ...def.sources,
    { id: "proxy.gitwarp.com", prefix: "https://proxy.gitwarp.com/", note: "社区", builtin: true }
  ]
});
assert.equal(schema4.sources.some((s) => s.id === "proxy.gitwarp.com"), false);
const afterDelete = A.normalizeSettings({ ...schemaMigrated, sources: schemaMigrated.sources.filter((s) => s.id !== "v6.gh-proxy.org") });
assert.equal(afterDelete.sources.some((s) => s.id === "v6.gh-proxy.org"), false);

// v1 -> v2 migration
const speedtest = { results: { "cdn.gh-proxy.org": { status: "ok", speedBps: 5 * 1024 * 1024 }, "hk.gh-proxy.org": { status: "ok", speedBps: 6 * 1024 * 1024 } } };
const migrated = A.normalizeSettings({ enabled: true, action: "open", selected: ["cdn.gh-proxy.org", "hk.gh-proxy.org"], strategy: "fastest" }, speedtest);
assert.equal(migrated.action, "open-copy");
assert.equal(migrated.selectedId, "hk.gh-proxy.org");
assert.equal(A.normalizeSettings({ selected: ["cdn.gh-proxy.org", "hk.gh-proxy.org"], strategy: "order" }).selectedId, "cdn.gh-proxy.org");

// Multi-round robust goodput parameters
assert.equal(P.PROBE_TTFB_TIMEOUT_MS, 5000);
assert.equal(P.PROBE_RETRY_TTFB_MS, 3000);
assert.equal(P.PROBE_STALL_TIMEOUT_MS, 2000);
assert.equal(P.PROBE_BIN_MS, 250);
assert.equal(P.PROBE_WARMUP_MS, 500);
assert.equal(P.PROBE_RAMP_MAX_MS, 1500);
assert.equal(P.PROBE_RAMP_CLIMB_RATIO, 1.5);
assert.equal(P.PROBE_SAMPLE_MIN_MS, 1500);
assert.equal(P.PROBE_SAMPLE_TARGET_BYTES, 1.5 * 1024 * 1024);
assert.equal(P.PROBE_SAMPLE_MAX_MS, 2400);
assert.equal(P.PROBE_SOURCE_MAX_MS, 8000);
assert.equal(P.PROBE_MIN_STEADY_BYTES, 128 * 1024);
assert.equal(P.PROBE_MIN_STEADY_MS, 120);
assert.equal(P.PROBE_TRIM_LOW_BINS, 1);
assert.equal(P.PROBE_ROUNDS, 2);
assert.equal(P.PROBE_ROUNDS_MAX, 3);
assert.equal(P.PROBE_SPREAD_RATIO, 2);
assert.equal(P.PROBE_OUTAGE_MIN_SOURCES, 4);
assert.equal(P.PROBE_TIEBREAK_RATIO, 1.2);
assert.equal(P.PROBE_INTER_SOURCE_PAUSE_MS, 250);
assert.equal(P.PROBE_RANGE_SPAN, 24 * 1024 * 1024);
assert.ok(P.PROBE_RANGE_SPAN > P.PROBE_SAMPLE_TARGET_BYTES);
const r1 = P.probeRange(P.PROBE_RANGE_SPAN);
assert.match(r1, /^bytes=(\d+)-(\d+)$/);
const [s1, e1] = r1.slice(6).split("-").map(Number);
assert.equal(e1 - s1 + 1, P.PROBE_RANGE_SPAN);
assert.ok(s1 >= 1024 * 1024);
assert.equal(P.probeRange(P.PROBE_RANGE_SPAN, 0), "bytes=0-" + (P.PROBE_RANGE_SPAN - 1));
assert.equal(P.PROBE_URLS.length, 4);
const plan = P.newProbePlan();
assert.ok(P.PROBE_URLS.includes(plan.url));
assert.equal(plan.offsets.length, P.PROBE_ROUNDS_MAX);
assert.ok(plan.offsets.every((o) => o >= 1024 * 1024 && o <= 33 * 1024 * 1024));

// Sorting and auto-pick (speed desc)
const sources = [
  { id: "a.example.com", prefix: "https://a.example.com/", note: "", builtin: false },
  { id: "b.example.com", prefix: "https://b.example.com/", note: "", builtin: false },
  { id: "c.example.com", prefix: "https://c.example.com/", note: "", builtin: false }
];
const results = {
  "a.example.com": { status: "ok", speedBps: 1 * 1024 * 1024 },
  "b.example.com": { status: "error", error: "超时" },
  "c.example.com": { status: "ok", speedBps: 3 * 1024 * 1024 }
};
const st = { results };
assert.deepEqual(A.sortSources(sources, st, "manual").map((s) => s.id), ["a.example.com", "b.example.com", "c.example.com"]);
assert.deepEqual(A.sortSources(sources, st, "speed").map((s) => s.id), ["c.example.com", "a.example.com", "b.example.com"]);
assert.equal(A.pickBestSource(sources, st), "c.example.com");
assert.equal(A.pickBestSource(sources, { results: { "b.example.com": results["b.example.com"] } }), null);

// Formatting
assert.equal(A.formatSpeed(6.41 * 1024 * 1024), "6.41 MB/s");
assert.equal(A.formatSpeed(750 * 1024), "750 KB/s");
assert.equal(A.fileNameFromUrl(original + "?token=abc"), "app.zip");

// Shared background service: progress must be persisted after each source so
// reopening the popup mid-test restores finished results instead of "waiting".
const store = { settings: A.defaultSettings(), speedtest: null, history: [] };
const writes = [];
const badges = [];
const api = {
  storage: {
    get: async (defaults) => ({ ...defaults, ...store }),
    set: async (values) => { Object.assign(store, values); writes.push(values); }
  },
  setBadge: async (text, title) => { badges.push({ text, title }); },
  writeClipboard: async () => true,
  keepAlive: () => {},
  getVersion: () => "0.0.1-beta1",
  openUrl: () => {},
  createMenu: () => {}
};
// Virtual clock lets us model multi-second TTFB / warmup / steady windows
// deterministically without sleeping in unit tests; timers are compressed 100x
// so 15 s retry cooldowns do not slow the suite down.
let virtualNow = 0;
const fakePerf = { now: () => virtualNow };
const fastSetTimeout = (fn, ms) => setTimeout(fn, Math.max(0, Math.round(ms / 100)));
const makeReader = (chunkBytes, stepMs) => () => ({
  read: async () => {
    virtualNow += stepMs;
    return { done: false, value: new Uint8Array(chunkBytes) };
  },
  cancel: async () => {},
  releaseLock: () => {}
});
const fastReader = makeReader(600 * 1024, 250);   // 2.4 MB/s
const slowReader = makeReader(100 * 1024, 250);   // 400 KB/s (must NOT be "timeout")
const requests = [];
const svcCtx = {
  GHAccel: A, performance: fakePerf, setTimeout: fastSetTimeout, clearTimeout, AbortController, Uint8Array,
  fetch: async (url, opts) => {
    if (url.includes("api.github.com/repos/luxxcas/gh-gkd/releases")) {
      return { ok: true, json: async () => [
        { tag_name: "v0.0.2-beta1", html_url: "https://github.com/luxxcas/gh-gkd/releases/tag/v0.0.2-beta1", prerelease: true },
        { tag_name: "v0.0.1", html_url: "https://github.com/luxxcas/gh-gkd/releases/tag/v0.0.1", prerelease: false },
        { tag_name: "v0.0.1-beta2", html_url: "https://github.com/luxxcas/gh-gkd/releases/tag/v0.0.1-beta2", prerelease: true }
      ] };
    }
    requests.push({ url, range: opts.headers.Range });
    if (url.includes("ghproxy.net/")) throw new Error("connect failed");
    const reader = url.includes("gh.mili.one/") ? slowReader : fastReader;
    return { status: 206, ok: true, body: { getReader: reader } };
  }
};
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), svcCtx);
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), svcCtx);
const core = svcCtx.createGGKDCore(api);
await core.handleMessage({ type: "RUN_SPEEDTEST" });
const passWrites = writes.filter((w) => w.speedtest && w.speedtest.running);
assert.equal(passWrites[0].speedtest.phase, "start");
assert.equal(passWrites[0].speedtest.currentId, null);
const sampleWrites = passWrites.filter((w) => w.speedtest.phase === "sample");
// ghproxy.net fails in round 1 and is skipped in round 2 (no wasted timeout).
assert.equal(sampleWrites.length, A.defaultSettings().sources.length * P.PROBE_ROUNDS - 1);
const firstPass = sampleWrites.slice(0, A.defaultSettings().sources.length).map((w) => w.speedtest.currentId);
const secondPass = sampleWrites.slice(A.defaultSettings().sources.length).map((w) => w.speedtest.currentId);
assert.deepEqual(secondPass, firstPass.filter((id) => id !== "ghproxy.net").reverse(),
  "round 2 must run in reverse order and skip dead sources");
assert.ok(sampleWrites[0].speedtest.currentId);
assert.equal(sampleWrites[0].speedtest.total, A.defaultSettings().sources.length);
assert.equal(sampleWrites[0].speedtest.order.length, A.defaultSettings().sources.length);
// Regression: live progress writes must carry completed results so the popup
// shows measured speeds (not blank "waiting" rows) during a global test.
assert.ok(sampleWrites.some((w) => Object.keys(w.speedtest.results || {}).length > 0),
  "progress must include provisional results");
const probeLog = JSON.parse(store.probeLog);
assert.equal(Object.keys(probeLog.samples).length, A.defaultSettings().sources.length);
assert.ok(probeLog.plan && probeLog.plan.url && probeLog.plan.offsets.length === P.PROBE_ROUNDS_MAX);
assert.equal(probeLog.samples["gh.mili.one"].error, undefined);
assert.ok(probeLog.samples["gh.mili.one"].speedKBs >= 350 && probeLog.samples["gh.mili.one"].speedKBs <= 450);
assert.equal(typeof probeLog.samples["gh.mili.one"].ttfbMs, "number");
assert.ok(probeLog.samples["gh.mili.one"].rounds.length >= P.PROBE_ROUNDS);
assert.ok(probeLog.samples["gh.mili.one"].maxKBs >= probeLog.samples["gh.mili.one"].minKBs);
assert.equal(probeLog.samples["ghproxy.net"].error, "连接失败");
const finalState = await core.handleMessage({ type: "GET_STATE" });
assert.deepEqual(Object.keys(finalState.speedtest).sort(), ["measuredAt", "results"]);
assert.equal(Object.keys(finalState.speedtest.results).length, A.defaultSettings().sources.length);
const firstResult = Object.values(finalState.speedtest.results)[0];
assert.equal(firstResult.status, "ok");
assert.deepEqual(Object.keys(firstResult).sort(), ["maxBps", "minBps", "speedBps", "status"]);
assert.deepEqual(finalState.speedtest.results["gh.mili.one"].status, "ok");
assert.ok(finalState.speedtest.results["gh.mili.one"].speedBps > 300 * 1024);
assert.equal((await core.handleMessage({ type: "ADD_SOURCE", input: "https://github.com/" })).ok, false);
const added = await core.handleMessage({ type: "ADD_SOURCE", input: "https://my-proxy.example.com/", note: "备用节点" });
assert.equal(added.ok, true);
assert.equal(store.settings.sources.find((s) => s.id === "my-proxy.example.com").note, "备用节点");
const badAdd = await core.handleMessage({ type: "ADD_SOURCE", input: "my-proxy.example.com" });
assert.equal(badAdd.ok, false);
assert.ok(badAdd.error.includes("https:// 开头"));

// Single-source test: same pipeline, preserves other results, cooldown on rapid clicks.
const single = await core.handleMessage({ type: "RUN_SINGLE_SPEEDTEST", id: "hk.gh-proxy.org" });
assert.equal(single.ok, true);
assert.equal(single.result.status, "ok");
assert.equal(Object.keys(single.speedtest.results).length, A.defaultSettings().sources.length);
const repeat = await core.handleMessage({ type: "RUN_SINGLE_SPEEDTEST", id: "hk.gh-proxy.org" });
assert.equal(repeat.cached, true);
assert.equal((await core.handleMessage({ type: "RUN_SINGLE_SPEEDTEST", id: "not-exist" })).ok, false);
// Consecutive manual single-source tests share the same benchmark file and offsets.
const before = requests.length;
await core.handleMessage({ type: "RUN_SINGLE_SPEEDTEST", id: "my-proxy.example.com" });
const secondBatch = requests.slice(before);
assert.ok(secondBatch.length > 0);
assert.ok(secondBatch.every((r) => r.url.includes(store.probePlan.url)));
assert.equal(secondBatch[0].range, "bytes=" + store.probePlan.offsets[0] + "-" +
  (store.probePlan.offsets[0] + P.PROBE_RANGE_SPAN - 1));

// Update check ignores prereleases and only offers the newest stable release.
const upd = await core.handleMessage({ type: "CHECK_UPDATE", auto: true });
assert.equal(upd.ok, true);
assert.equal(upd.latest.tag, "v0.0.1");
const dailyAgain = await core.handleMessage({ type: "CHECK_UPDATE", auto: true });
assert.equal(dailyAgain.cached, true);
const manual = await core.handleMessage({ type: "CHECK_UPDATE", auto: false });
assert.equal(manual.cached, undefined);
assert.equal(manual.latest.tag, "v0.0.1");

// Selecting a source must persist its exact id (radio value must never be omitted).
const chosen = "gh.mili.one";
const picked = await core.handleMessage({ type: "UPDATE_SETTINGS", patch: { selectedId: chosen } });
assert.equal(picked.selectedId, chosen);
assert.equal((await core.handleMessage({ type: "GET_STATE" })).settings.selectedId, chosen);

// Unified badge: plain progress number + full x/y tooltip on both browsers.
const progressBadges = badges.filter((b) => /^\d+$/.test(b.text)).slice(0, 10);
assert.deepEqual(progressBadges.map((b) => b.text), ["1","2","3","4","5","6","7","8","9","10"]);
assert.equal(progressBadges[9].title, "GGKD · 测速 10/10");
assert.deepEqual(badges[badges.length - 1], { text: "✓", title: "GGKD" });

// Deleting the selected source must persist a valid replacement selection.
const beforeDelete = (await core.handleMessage({ type: "GET_STATE" })).settings;
await core.handleMessage({ type: "UPDATE_SETTINGS", patch: { selectedId: beforeDelete.sources[1].id } });
const del = await core.handleMessage({ type: "DELETE_SOURCE", id: beforeDelete.sources[1].id });
assert.equal(del.ok, true);
assert.equal(store.settings.selectedId, beforeDelete.sources[0].id);

// Regression: systemic outage (consecutive zero-byte failures) stops early,
// while individual slow/failed proxies never abort the whole run.
const abortStore = { settings: A.defaultSettings(), speedtest: null, history: [] };
let abortCalls = 0;
const abortApi = {
  storage: {
    get: async (d) => ({ ...d, ...abortStore }),
    set: async (v) => Object.assign(abortStore, v)
  },
  setBadge: async () => {}, writeClipboard: async () => true,
  keepAlive: () => {}, getVersion: () => "0.0.1-beta7", openUrl: () => {}, createMenu: () => {}
};
const abortCtx = {
  GHAccel: A, performance, setTimeout: fastSetTimeout, clearTimeout, AbortController, Uint8Array,
  fetch: async () => { abortCalls++; throw new Error("connect failed"); }
};
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), abortCtx);
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), abortCtx);
const abortCore = abortCtx.createGGKDCore(abortApi);
const abortRes = await abortCore.handleMessage({ type: "RUN_SPEEDTEST" });
assert.equal(abortRes.aborted, true);
assert.equal(Object.keys(abortRes.speedtest.results).length, A.defaultSettings().sources.length);
// Outage is declared only after every source has been tried (never mid-sweep).
assert.equal(abortCalls, A.defaultSettings().sources.length * 2);
assert.equal(abortRes.speedtest.results["github.com"].error, "网络不可用");

// Regression: in speed-sort mode a global test must freeze the CURRENT displayed
// order (speed ranking), never snap back to the underlying manual source order
// when the first progress write reaches the popup.
const orderStore = {
  settings: {
    ...A.defaultSettings(),
    sortMode: "speed",
    sources: [
      { id: "z.example.com", prefix: "https://z.example.com/", note: "", builtin: false },
      { id: "y.example.com", prefix: "https://y.example.com/", note: "", builtin: false },
      { id: "x.example.com", prefix: "https://x.example.com/", note: "", builtin: false }
    ]
  },
  speedtest: { results: {
    "z.example.com": { status: "ok", speedBps: 1 * 1024 * 1024 },
    "y.example.com": { status: "ok", speedBps: 3 * 1024 * 1024 },
    "x.example.com": { status: "ok", speedBps: 2 * 1024 * 1024 }
  } },
  history: []
};
const orderWrites = [];
const orderApi = {
  storage: {
    get: async (d) => ({ ...d, ...orderStore }),
    set: async (v) => { Object.assign(orderStore, v); orderWrites.push(v); }
  },
  setBadge: async () => {}, writeClipboard: async () => true,
  keepAlive: () => {}, getVersion: () => "0.0.1-beta10", openUrl: () => {}, createMenu: () => {}
};
const orderCtx = {
  GHAccel: A, performance: fakePerf, setTimeout: fastSetTimeout, clearTimeout, AbortController, Uint8Array,
  fetch: async () => ({ status: 206, ok: true, body: { getReader: fastReader } })
};
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), orderCtx);
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), orderCtx);
const orderCore = orderCtx.createGGKDCore(orderApi);
await orderCore.handleMessage({ type: "RUN_SPEEDTEST" });
const displayOrder = A.sortSources(
  orderStore.settings.sources,
  { results: {
    "z.example.com": { status: "ok", speedBps: 1 * 1024 * 1024 },
    "y.example.com": { status: "ok", speedBps: 3 * 1024 * 1024 },
    "x.example.com": { status: "ok", speedBps: 2 * 1024 * 1024 }
  } },
  "speed"
).map((s) => s.id);
assert.deepEqual(displayOrder, ["y.example.com", "x.example.com", "z.example.com"]);
const frozenWrites = orderWrites.filter((w) => w.speedtest && w.speedtest.order);
assert.ok(frozenWrites.length >= 2);
assert.deepEqual(frozenWrites[0].speedtest.order, displayOrder);
for (const w of frozenWrites) assert.deepEqual(w.speedtest.order, displayOrder);
assert.deepEqual(
  frozenWrites.filter((w) => w.speedtest.phase === "sample").map((w) => w.speedtest.currentId),
  displayOrder.concat(displayOrder.slice().reverse())
);

// Regression: a proxy cutting the stream after delivering 5 MB is REAL speed
// (never "连接失败"), and a failed round is retried immediately within the
// source measurement so full and single tests share one robust pipeline.
const robustStore = {
  settings: {
    ...A.defaultSettings(),
    sources: [
      { id: "a.example.com", prefix: "https://a.example.com/", note: "", builtin: false },
      { id: "b.example.com", prefix: "https://b.example.com/", note: "", builtin: false },
      { id: "c.example.com", prefix: "https://c.example.com/", note: "", builtin: false }
    ]
  },
  speedtest: null,
  history: []
};
const robustApi = {
  storage: {
    get: async (d) => ({ ...d, ...robustStore }),
    set: async (v) => Object.assign(robustStore, v)
  },
  setBadge: async () => {}, writeClipboard: async () => true,
  keepAlive: () => {}, getVersion: () => "0.0.1-beta13", openUrl: () => {}, createMenu: () => {}
};
let bCalls = 0;
const truncatedReader = () => {
  let n = 0;
  return {
    read: async () => {
      n++;
      if (n === 1) { virtualNow += 100; return { done: false, value: new Uint8Array(600 * 1024) }; }
      if (n === 2) { virtualNow += 600; return { done: false, value: new Uint8Array(100 * 1024) }; }
      if (n === 3) { virtualNow += 200; return { done: false, value: new Uint8Array(5 * 1024 * 1024) }; }
      throw new Error("network reset");
    },
    cancel: async () => {}, releaseLock: () => {}
  };
};
const robustCtx = {
  GHAccel: A, performance: fakePerf, setTimeout: fastSetTimeout, clearTimeout, AbortController, Uint8Array,
  fetch: async (url) => {
    if (url.includes("b.example.com/")) {
      bCalls++;
      if (bCalls === 1) throw new Error("upstream busy");
    }
    const reader = url.includes("c.example.com/") ? truncatedReader : fastReader;
    return { status: 206, ok: true, body: { getReader: reader } };
  }
};
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), robustCtx);
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), robustCtx);
const robustCore = robustCtx.createGGKDCore(robustApi);
const robustRes = await robustCore.handleMessage({ type: "RUN_SPEEDTEST" });
assert.equal(robustRes.speedtest.results["b.example.com"].status, "ok");
assert.ok(bCalls >= 2);
assert.equal(robustRes.speedtest.results["c.example.com"].status, "ok");
assert.ok(robustRes.speedtest.results["c.example.com"].speedBps > 10 * 1024 * 1024);
const robustLog = JSON.parse(robustStore.probeLog);
assert.ok(robustLog.samples["c.example.com"].rounds.length >= P.PROBE_ROUNDS);
assert.equal(robustLog.samples["c.example.com"].rounds[0].error, undefined);

// Regression: keep high-speed cache-hit bins (lower-trim only drops the worst
// stall), matching Ookla peak-sustained / Cloudflare high-percentile practice.
const burstStore = {
  settings: {
    ...A.defaultSettings(),
    sources: [{ id: "z.example.com", prefix: "https://z.example.com/", note: "", builtin: false }]
  },
  speedtest: null,
  history: []
};
const burstApi = {
  storage: {
    get: async (d) => ({ ...d, ...burstStore }),
    set: async (v) => Object.assign(burstStore, v)
  },
  setBadge: async () => {}, writeClipboard: async () => true,
  keepAlive: () => {}, getVersion: () => "0.0.1-beta16", openUrl: () => {}, createMenu: () => {}
};
const burstRatesKBs = [79, 5, 1123, 0, 0, 23363, 92, 2571, 5];
const burstReader = () => {
  let i = 0;
  return {
    read: async () => {
      virtualNow += P.PROBE_BIN_MS;
      if (i >= burstRatesKBs.length) throw new Error("stream cut");
      const rateKBs = burstRatesKBs[i++];
      const bytes = Math.round(rateKBs * (P.PROBE_BIN_MS / 1000) * 1024);
      return { done: false, value: new Uint8Array(bytes) };
    },
    cancel: async () => {}, releaseLock: () => {}
  };
};
const burstCtx = {
  GHAccel: A, performance: fakePerf, setTimeout: fastSetTimeout,
  clearTimeout, AbortController, Uint8Array, fetch: async () =>
    ({ status: 206, ok: true, body: { getReader: burstReader } })
};
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), burstCtx);
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), burstCtx);
const burstCore = burstCtx.createGGKDCore(burstApi);
const burstRes = await burstCore.handleMessage({ type: "RUN_SPEEDTEST" });
assert.equal(burstRes.speedtest.results["z.example.com"].status, "ok");
assert.ok(burstRes.speedtest.results["z.example.com"].speedBps > 3000 * 1024,
  "high-speed cache-hit bin must not be trimmed away");

// Regression: four cold-starting sources at the front must NOT trigger a
// false network outage and skip healthy sources further down the list.
const coldStore = {
  settings: {
    ...A.defaultSettings(),
    sources: Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}.example.com`, prefix: `https://s${i}.example.com/`, note: "", builtin: false
    }))
  },
  speedtest: null,
  history: []
};
const coldApi = {
  storage: {
    get: async (d) => ({ ...d, ...coldStore }),
    set: async (v) => Object.assign(coldStore, v)
  },
  setBadge: async () => {}, writeClipboard: async () => true,
  keepAlive: () => {}, getVersion: () => "0.0.1-beta18", openUrl: () => {}, createMenu: () => {}
};
const coldCtx = {
  GHAccel: A, performance: fakePerf, setTimeout: fastSetTimeout,
  clearTimeout, AbortController, Uint8Array,
  fetch: async (url) => {
    const n = Number(url.match(/s(\d)\.example\.com/)[1]);
    if (n < 4) throw new Error("connect failed");
    return { status: 206, ok: true, body: { getReader: fastReader } };
  }
};
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), coldCtx);
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), coldCtx);
const coldRes = await coldCtx.createGGKDCore(coldApi).handleMessage({ type: "RUN_SPEEDTEST" });
assert.notEqual(coldRes.aborted, true, "must not abort on four leading cold sources");
assert.equal(coldRes.speedtest.results["s4.example.com"].status, "ok");
assert.equal(coldRes.speedtest.results["s5.example.com"].status, "ok");

// Regression: when only beta releases exist, update check must stay silent.
const betaOnlyStore = { settings: A.defaultSettings(), speedtest: null, history: [] };
const betaOnlyApi = {
  storage: {
    get: async (d) => ({ ...d, ...betaOnlyStore }),
    set: async (v) => Object.assign(betaOnlyStore, v)
  },
  setBadge: async () => {}, writeClipboard: async () => true,
  keepAlive: () => {}, getVersion: () => "0.0.1-beta18",
  openUrl: () => {}, createMenu: () => {}
};
const betaOnlyCtx = {
  GHAccel: A, performance: fakePerf, setTimeout: fastSetTimeout, clearTimeout,
  AbortController, Uint8Array, fetch: async () => ({ ok: true, json: async () => [
    { tag_name: "v0.0.1-beta19", html_url: "https://github.com/luxxcas/gh-gkd/releases/tag/v0.0.1-beta19", prerelease: true }
  ] })
};
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), betaOnlyCtx);
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), betaOnlyCtx);
const betaOnly = await betaOnlyCtx.createGGKDCore(betaOnlyApi)
  .handleMessage({ type: "CHECK_UPDATE", auto: false });
assert.equal(betaOnly.ok, true);
assert.equal(betaOnly.latest, null, "beta tags must never trigger an update prompt");
// A stable release must outrank the last beta (no version downgrade).
const stableReadyCtx = {
  GHAccel: A, performance: fakePerf, setTimeout: fastSetTimeout, clearTimeout,
  AbortController, Uint8Array, fetch: async () => ({ ok: true, json: async () => [
    { tag_name: "v0.0.1-beta20", html_url: "https://github.com/luxxcas/gh-gkd/releases/tag/v0.0.1-beta20", prerelease: true },
    { tag_name: "v0.0.1", html_url: "https://github.com/luxxcas/gh-gkd/releases/tag/v0.0.1", prerelease: false }
  ] })
};
const stableReadyStore = { settings: A.defaultSettings(), speedtest: null, history: [] };
const stableReadyApi = {
  storage: {
    get: async (d) => ({ ...d, ...stableReadyStore }),
    set: async (v) => Object.assign(stableReadyStore, v)
  },
  setBadge: async () => {}, writeClipboard: async () => true,
  keepAlive: () => {}, getVersion: () => "0.0.1-beta20",
  openUrl: () => {}, createMenu: () => {}
};
vm.runInNewContext(fs.readFileSync(path.join(root, "probe.js"), "utf8"), stableReadyCtx);
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), stableReadyCtx);
const stableReady = await stableReadyCtx.createGGKDCore(stableReadyApi)
  .handleMessage({ type: "CHECK_UPDATE", auto: false });
assert.equal(stableReady.latest && stableReady.latest.tag, "v0.0.1");

console.log("core tests passed");
