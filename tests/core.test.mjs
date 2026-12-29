import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ctx = { URL, Set, Map, Math, Date, String, Array, isFinite, decodeURIComponent };
vm.runInNewContext(fs.readFileSync(path.join(root, "common.js"), "utf8"), ctx);
const A = ctx.GHAccel;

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

// Adaptive multi-round steady-state probe parameters
assert.equal(A.PROBE_PING_BYTES, 1024);
assert.equal(A.PROBE_PING_TIMEOUT_MS, 1800);
assert.equal(A.PROBE_PING_DEGRADED_MS, 1200);
assert.equal(A.PROBE_WARMUP_MS, 150);
assert.equal(A.PROBE_MIN_WINDOW_MS, 500);
assert.equal(A.PROBE_MAX_WINDOW_MS, 1200);
assert.equal(A.PROBE_TARGET_BYTES, 256 * 1024);
assert.equal(A.PROBE_MAX_BYTES, 1024 * 1024);
assert.equal(A.PROBE_MIN_BYTES, 32 * 1024);
assert.equal(A.PROBE_ROUNDS_MAX, 4);
assert.equal(A.PROBE_CONVERGE_RATIO, 1.6);
assert.equal(A.PROBE_SCREEN_TIMEOUT_MS, 2500);
assert.equal(A.PROBE_RETRY_TIMEOUT_MS, 7000);
assert.equal(A.PROBE_DEGRADED_RETRY_MS, 4500);
assert.equal(A.PROBE_TIMEOUT_MS, 7000);
assert.equal(A.PROBE_RETRY_TOTAL_MS, 18000);
assert.equal(A.PROBE_TOTAL_BUDGET_MS, 40000);
// Proper even-length median (no upward bias when two rounds differ).
assert.equal(A.summarizeRounds([100, 400]).median, 250);
assert.equal(A.summarizeRounds([100, 200, 400]).median, 200);

// Median + convergence resist jitter/stalls
const stable = A.summarizeRounds([1.0, 1.25, 1.4].map((x) => x * 1024 * 1024));
assert.equal(stable.converged, true);
assert.equal(stable.median, 1.25 * 1024 * 1024);
const jittery = A.summarizeRounds([0.05, 1.2, 1.4].map((x) => x * 1024 * 1024));
assert.equal(jittery.converged, false);
assert.equal(jittery.median, 1.2 * 1024 * 1024);
assert.equal(A.summarizeRounds([]), null);
const r1 = A.probeRange(A.PROBE_RANGE_SPAN);
assert.match(r1, /^bytes=(\d+)-(\d+)$/);
const [s1, e1] = r1.slice(6).split("-").map(Number);
assert.equal(e1 - s1 + 1, A.PROBE_RANGE_SPAN);
assert.ok(s1 >= 1024 * 1024);
assert.equal(A.probeRange(A.PROBE_RANGE_SPAN, 0), "bytes=0-" + (A.PROBE_RANGE_SPAN - 1));
assert.equal(A.PROBE_URLS.length, 4);
const plan = A.newProbePlan();
assert.ok(A.PROBE_URLS.includes(plan.url));
assert.equal(plan.offsets.length, A.PROBE_ROUNDS_MAX);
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
const fakeReader = () => ({
  read: async () => ({ done: false, value: new Uint8Array(300000) }),
  cancel: async () => {},
  releaseLock: () => {}
});
const requests = [];
const svcCtx = {
  GHAccel: A, performance, setTimeout, clearTimeout, AbortController, Uint8Array,
  fetch: async (url, opts) => {
    if (url.includes("api.github.com/repos/luxxcas/gh-gkd/releases")) {
      return { ok: true, json: async () => [
        { tag_name: "v0.0.1-beta2", html_url: "https://github.com/luxxcas/gh-gkd/releases/tag/v0.0.1-beta2", prerelease: true },
        { tag_name: "v0.0.1-beta1", html_url: "https://github.com/luxxcas/gh-gkd/releases/tag/v0.0.1-beta1", prerelease: true }
      ] };
    }
    requests.push({ url, range: opts.headers.Range });
    return { status: 206, ok: true, body: { getReader: fakeReader } };
  }
};
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), svcCtx);
const core = svcCtx.createGGKDCore(api);
await core.handleMessage({ type: "RUN_SPEEDTEST" });
const passWrites = writes.filter((w) => w.speedtest && w.speedtest.running && w.speedtest.phase === "screen");
assert.equal(passWrites.length, A.defaultSettings().sources.length);
assert.ok(passWrites[0].speedtest.currentId);
assert.equal(passWrites[passWrites.length - 1].speedtest.total, A.defaultSettings().sources.length);
assert.ok(writes.some((w) => w.speedtest && w.speedtest.phase === "confirm"));
const finalState = await core.handleMessage({ type: "GET_STATE" });
assert.deepEqual(Object.keys(finalState.speedtest).sort(), ["measuredAt", "results"]);
assert.equal(Object.keys(finalState.speedtest.results).length, A.defaultSettings().sources.length);
const firstResult = Object.values(finalState.speedtest.results)[0];
assert.equal(firstResult.status, "ok");
assert.deepEqual(Object.keys(firstResult).sort(), ["speedBps", "status"]);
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
  (store.probePlan.offsets[0] + A.PROBE_RANGE_SPAN - 1));

// Update check compares beta tags numerically and enforces one auto check per day.
const upd = await core.handleMessage({ type: "CHECK_UPDATE", auto: true });
assert.equal(upd.ok, true);
assert.equal(upd.latest.tag, "v0.0.1-beta2");
const dailyAgain = await core.handleMessage({ type: "CHECK_UPDATE", auto: true });
assert.equal(dailyAgain.cached, true);
const manual = await core.handleMessage({ type: "CHECK_UPDATE", auto: false });
assert.equal(manual.cached, undefined);
assert.equal(manual.latest.tag, "v0.0.1-beta2");

// Selecting a source must persist its exact id (radio value must never be omitted).
const chosen = "gh.mili.one";
const picked = await core.handleMessage({ type: "UPDATE_SETTINGS", patch: { selectedId: chosen } });
assert.equal(picked.selectedId, chosen);
assert.equal((await core.handleMessage({ type: "GET_STATE" })).settings.selectedId, chosen);

// Unified badge: plain progress number + full x/y tooltip on both browsers.
const progressBadges = badges.filter((b) => /^\d+$/.test(b.text)).slice(0, 10);
assert.deepEqual(progressBadges.map((b) => b.text), ["1","2","3","4","5","6","7","8","9","10"]);
assert.equal(progressBadges[9].title, "GGKD · 测速中 10/10");
assert.deepEqual(badges[badges.length - 1], { text: "✓", title: "GGKD" });

// Deleting the selected source must persist a valid replacement selection.
const beforeDelete = (await core.handleMessage({ type: "GET_STATE" })).settings;
await core.handleMessage({ type: "UPDATE_SETTINGS", patch: { selectedId: beforeDelete.sources[1].id } });
const del = await core.handleMessage({ type: "DELETE_SOURCE", id: beforeDelete.sources[1].id });
assert.equal(del.ok, true);
assert.equal(store.settings.selectedId, beforeDelete.sources[0].id);

// Regression: early failures must not starve later sources, and failures get a
// full-budget retry so global results agree with manual single-source tests.
const retryStore = { settings: A.defaultSettings(), speedtest: null, history: [] };
let retryCalls = 0;
const retryApi = {
  storage: {
    get: async (d) => ({ ...d, ...retryStore }),
    set: async (v) => Object.assign(retryStore, v)
  },
  setBadge: async () => {}, writeClipboard: async () => true,
  keepAlive: () => {}, getVersion: () => "0.0.1-beta4", openUrl: () => {}, createMenu: () => {}
};
const retryCtx = {
  GHAccel: A, performance, setTimeout, clearTimeout, AbortController, Uint8Array,
  fetch: async (url, opts) => {
    retryCalls++;
    const host = url.split("/")[2];
    const failedFirst = ["cdn.gh-proxy.org", "v4.gh-proxy.org", "hk.gh-proxy.org"].includes(host);
    if (failedFirst && retryCalls <= 3) throw new Error("connect failed");
    return { status: 206, ok: true, body: { getReader: fakeReader } };
  }
};
vm.runInNewContext(fs.readFileSync(path.join(root, "core.js"), "utf8"), retryCtx);
const retryCore = retryCtx.createGGKDCore(retryApi);
const retryRes = await retryCore.handleMessage({ type: "RUN_SPEEDTEST" });
assert.equal(retryRes.aborted, undefined);
assert.equal(Object.keys(retryRes.speedtest.results).length, A.defaultSettings().sources.length);
assert.equal(retryRes.speedtest.results["cdn.gh-proxy.org"].status, "ok");
assert.equal(retryRes.speedtest.results["hk.gh-proxy.org"].status, "ok");

console.log("core tests passed");
