/* Chromium MV3 adapter: injects chrome APIs into the shared GGKD core. */
"use strict";
importScripts("version.js", "common.js", "probe.js", "core.js");

let offscreenPromise = null;
let keepAliveTimer = null;

async function ensureOffscreen() {
  if (offscreenPromise) return offscreenPromise;
  offscreenPromise = (async () => {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (!contexts.length) {
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["CLIPBOARD"],
        justification: "Write accelerated GitHub link to clipboard"
      });
    }
  })().catch((err) => {
    offscreenPromise = null;
    throw err;
  });
  return offscreenPromise;
}

async function writeClipboard(text) {
  try {
    await ensureOffscreen();
    return await chrome.runtime.sendMessage({ type: "OFFSCREEN_COPY", text });
  } catch (_) {
    return false;
  }
}

const core = createGGKDCore({
  storage: {
    get: (defaults) => chrome.storage.local.get(defaults),
    set: (values) => chrome.storage.local.set(values)
  },
  setBadge: async (text, title) => {
    await chrome.action.setBadgeText({ text: String(text || "") });
    try { await chrome.action.setTitle({ title: title || "GGKD" }); } catch (_) {}
    if (text) await chrome.action.setBadgeBackgroundColor({ color: "#2F81F7" });
  },
  writeClipboard,
  getVersion: () => (typeof GGKD_RELEASE_TAG === "string" ? GGKD_RELEASE_TAG : chrome.runtime.getManifest().version),
  openUrl: (url) => chrome.tabs.create({ url }),
  // MV3 service workers sleep when idle; a light storage read keeps them alive during a test.
  keepAlive: (active) => {
    if (keepAliveTimer) clearInterval(keepAliveTimer);
    keepAliveTimer = active
      ? setInterval(() => { chrome.storage.local.get("ping").catch(() => {}); }, 10000)
      : null;
  },
  createMenu: (id, title, onClick) => {
    // MV3 service workers restart and re-run startup: ignore duplicate menu id.
    try { chrome.contextMenus.create({ id, title, contexts: ["link", "selection"] }); } catch (_) {}
    chrome.contextMenus.onClicked.addListener(onClick);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  core.handleMessage(message).then(sendResponse, () => sendResponse(null));
  return true;
});
core.initMenus();
