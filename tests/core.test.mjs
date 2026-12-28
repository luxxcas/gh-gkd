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

// Default settings & URL conversion
const def = A.defaultSettings();
assert.equal(def.action, "open-copy");
assert.equal(def.selectedId, "hk.gh-proxy.org");
assert.equal(def.sources.length, 5);
const original = "https://github.com/owner/repo/releases/download/v1/app.zip";
assert.equal(A.buildAcceleratedUrl(original, def), "https://hk.gh-proxy.org/" + original);
assert.equal(A.buildAcceleratedUrl(original, { ...def, selectedId: "cdn.gh-proxy.org" }), "https://cdn.gh-proxy.org/" + original);
assert.equal(A.buildAcceleratedUrl(original, { ...def, selectedId: "missing" }), null);

// v1 -> v2 migration
const speedtest = { results: { "cdn.gh-proxy.org": { status: "ok", speedBps: 5 * 1024 * 1024 }, "hk.gh-proxy.org": { status: "ok", speedBps: 6 * 1024 * 1024 } } };
const migrated = A.normalizeSettings({ enabled: true, action: "open", selected: ["cdn.gh-proxy.org", "hk.gh-proxy.org"], strategy: "fastest" }, speedtest);
assert.equal(migrated.action, "open-copy");
assert.equal(migrated.selectedId, "hk.gh-proxy.org");
assert.equal(A.normalizeSettings({ selected: ["cdn.gh-proxy.org", "hk.gh-proxy.org"], strategy: "order" }).selectedId, "cdn.gh-proxy.org");

// Probe ranges
assert.equal(A.PROBE_LIGHT_BYTES, 1024);
assert.equal(A.PROBE_ROUNDS, 2);
const r1 = A.probeRange(A.PROBE_LIGHT_BYTES);
assert.match(r1, /^bytes=(\d+)-(\d+)$/);
const [s1, e1] = r1.slice(6).split("-").map(Number);
assert.equal(e1 - s1 + 1, 1024);
assert.ok(s1 >= 1024 * 1024);

// Sorting and auto-pick (throughput mode ranks by speed desc)
const sources = [
  { id: "a.example.com", prefix: "https://a.example.com/", note: "", builtin: false },
  { id: "b.example.com", prefix: "https://b.example.com/", note: "", builtin: false },
  { id: "c.example.com", prefix: "https://c.example.com/", note: "", builtin: false }
];
const results = {
  "a.example.com": { status: "ok", mode: "throughput", speedBps: 1 * 1024 * 1024, latencyMs: 100 },
  "b.example.com": { status: "error", mode: "throughput", error: "超时" },
  "c.example.com": { status: "ok", mode: "throughput", speedBps: 3 * 1024 * 1024, latencyMs: 300 }
};
const st = { mode: "throughput", results };
assert.deepEqual(A.sortSources(sources, st, "manual").map((s) => s.id), ["a.example.com", "b.example.com", "c.example.com"]);
assert.deepEqual(A.sortSources(sources, st, "speed").map((s) => s.id), ["c.example.com", "a.example.com", "b.example.com"]);
assert.equal(A.pickBestSource(sources, st), "c.example.com");
assert.equal(A.pickBestSource(sources, { results: { "b.example.com": results["b.example.com"] } }), null);

// Light mode ranks by latency asc and does not require speedBps
const light = {
  mode: "light",
  results: {
    "a.example.com": { status: "ok", mode: "light", latencyMs: 300 },
    "b.example.com": { status: "error", mode: "light", error: "超时" },
    "c.example.com": { status: "ok", mode: "light", latencyMs: 120 }
  }
};
assert.deepEqual(A.sortSources(sources, light, "speed").map((s) => s.id), ["c.example.com", "a.example.com", "b.example.com"]);
assert.equal(A.pickBestSource(sources, light), "c.example.com");

// Formatting
assert.equal(A.formatSpeed(6.41 * 1024 * 1024), "6.41 MB/s");
assert.equal(A.formatSpeed(750 * 1024), "750 KB/s");
assert.equal(A.formatLatency(226.4), "226 ms");
assert.equal(A.fileNameFromUrl(original + "?token=abc"), "app.zip");

console.log("core tests passed");
