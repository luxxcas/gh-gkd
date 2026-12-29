/* Content script: intercept GitHub download clicks according to the chosen action. */
(() => {
  "use strict";

  const { defaultSettings, normalizeSettings, detectGithubDownload, buildAcceleratedUrl } = GHAccel;
  let settings = defaultSettings();
  let toastHost = null;
  let toastTimer = null;

  // Read storage directly instead of messaging the background in every open tab.
  async function loadSettings() {
    try {
      const { settings: saved } = await browser.storage.local.get({ settings: defaultSettings() });
      if (saved && Array.isArray(saved.sources)) settings = normalizeSettings(saved);
    } catch (_) {}
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings && changes.settings.newValue) {
      settings = normalizeSettings(changes.settings.newValue);
    }
  });
  loadSettings();

  function legacyCopy(text) {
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

  function showToast(sourceId, message, retryUrl) {
    if (!toastHost || !toastHost.isConnected) {
      toastHost = document.createElement("div");
      const shadow = toastHost.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = `
        :host { all: initial; }
        .box { position: fixed; right: 18px; bottom: 18px; z-index: 2147483647;
          max-width: 320px; padding: 10px 12px; border-radius: 9px;
          background: #f0f7ff; color: #0969da; border: 1px solid #b6d7ff;
          display: flex; gap: 10px; align-items: flex-start;
          box-shadow: 0 8px 24px rgba(31,35,40,.18);
          font: 12px/1.5 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
        .title { font-weight: 600; }
        .detail { color: #0969da; font-size: 11px; }
        .close { background: none; border: 0; color: #0969da; cursor: pointer; font-size: 15px; padding: 0; }
        .retry { margin-top: 5px; background: #2f81f7; border: 0; color: #fff;
          border-radius: 5px; padding: 3px 8px; cursor: pointer; font-size: 11px; }
        :host([data-theme="dark"]) .box { background: #13233a; color: #79c0ff; border: 1px solid #1f6feb; }
        :host([data-theme="dark"]) .detail, :host([data-theme="dark"]) .close { color: #79c0ff; }
      `;
      shadow.appendChild(style);
      const box = document.createElement("div");
      box.className = "box";
      shadow.appendChild(box);
      (document.body || document.documentElement).appendChild(toastHost);
    }
    toastHost.dataset.theme = settings.theme === "dark" ? "dark" : "light";
    const box = toastHost.shadowRoot.querySelector(".box");
    box.textContent = "";
    const content = document.createElement("div");
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = message.title;
    const detail = document.createElement("div");
    detail.className = "detail";
    detail.textContent = message.detail ? message.detail + " · " + sourceId : sourceId;
    content.append(title, detail);
    if (message.retry && retryUrl) {
      const retry = document.createElement("button");
      retry.className = "retry";
      retry.textContent = "重试复制";
      retry.addEventListener("click", () => {
        if (legacyCopy(retryUrl)) showToast(sourceId, { title: "已复制链接", detail: "可粘贴到第三方下载器" });
      });
      content.appendChild(retry);
    }
    const close = document.createElement("button");
    close.className = "close";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭提示");
    const dismissToast = () => {
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = null;
      if (toastHost) toastHost.remove();
      toastHost = null;
    };
    close.addEventListener("click", dismissToast);
    box.append(content, close);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(dismissToast, 3500);
  }

  document.addEventListener("click", (event) => {
    if (!settings.enabled) return;
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const anchor = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!anchor) return;

    const detected = detectGithubDownload(anchor.getAttribute("href"), document.baseURI, anchor.hasAttribute("download"));
    if (!detected) return;
    const acceleratedUrl = buildAcceleratedUrl(detected.href, settings);
    if (!acceleratedUrl) return;

    const action = settings.action;
    const sourceId = settings.selectedId;
    const isDirect = !!(settings.sources.find((s) => s.id === sourceId) || {}).direct;
    // Prevent page scripts from overriding our choice; only "copy" cancels navigation.
    event.stopImmediatePropagation();
    if (action === "copy") {
      event.preventDefault();
    } else {
      const originalAttr = anchor.getAttribute("href");
      anchor.setAttribute("href", acceleratedUrl);
      setTimeout(() => {
        try {
          if (anchor.isConnected && anchor.getAttribute("href") === acceleratedUrl) {
            anchor.setAttribute("href", originalAttr);
          }
        } catch (_) {}
      }, 300);
    }

    const wantsCopy = action !== "open";
    const copied = wantsCopy
      ? (navigator.clipboard && navigator.clipboard.writeText
          ? navigator.clipboard.writeText(acceleratedUrl).then(() => true, () => false)
          : Promise.resolve(legacyCopy(acceleratedUrl)))
      : Promise.resolve(true);

    copied.then((ok) => {
      const doneTitle = isDirect ? "已按原直链下载" : "已加速下载";
      const copyTitle = isDirect ? "已复制原直链" : "已复制加速链接";
      if (action === "copy") {
        showToast(sourceId, ok
          ? { title: copyTitle, detail: "可粘贴到第三方下载器" }
          : { title: "复制失败", detail: "请从工具栏手动复制", retry: true }, acceleratedUrl);
      } else if (action === "open-copy") {
        showToast(sourceId, ok
          ? { title: doneTitle, detail: "链接已复制到剪贴板" }
          : { title: doneTitle, detail: "复制失败，可在工具栏复制", retry: true }, acceleratedUrl);
      } else {
        showToast(sourceId, { title: doneTitle, detail: "" });
      }
      browser.runtime.sendMessage(
        ok
          ? { type: "NOTIFY_CONVERTED", originalUrl: detected.href, acceleratedUrl, sourceId }
          : { type: "RECORD_COPY", url: detected.href, sourceId }
      ).catch(() => {});
    });
  }, true);
})();
