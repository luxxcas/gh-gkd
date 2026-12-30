/* Firefox MV2 adapter: injects browser APIs into the shared GGKD core. */
(() => {
  "use strict";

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

  const core = createGGKDCore({
    storage: {
      get: (defaults) => browser.storage.local.get(defaults),
      set: (values) => browser.storage.local.set(values)
    },
    setBadge: async (text, title) => {
      await browser.browserAction.setBadgeText({ text: String(text || "") });
      try { await browser.browserAction.setTitle({ title: title || "GGKD" }); } catch (_) {}
      if (text) await browser.browserAction.setBadgeBackgroundColor({ color: "#2F81F7" });
    },
    writeClipboard,
    keepAlive: () => {},
    getVersion: () => (typeof GGKD_RELEASE_TAG === "string" ? GGKD_RELEASE_TAG : browser.runtime.getManifest().version),
    openUrl: (url) => browser.tabs.create({ url }),
    createMenu: (id, title, onClick) => {
      if (!browser.menus || !browser.menus.create) return;
      browser.menus.create({ id, title, contexts: ["link", "selection"] });
      browser.menus.onClicked.addListener(onClick);
    }
  });

  browser.runtime.onMessage.addListener((msg) => core.handleMessage(msg).catch(() => null));
  core.initMenus();
})();
