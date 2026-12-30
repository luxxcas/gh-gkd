/* Popup and options UI. */
(() => {
  "use strict";

  const {
    defaultSettings,
    sortSources,
    formatSpeed,
    formatTime,
    fileNameFromUrl
  } = GHAccel;

  const $ = (id) => document.getElementById(id);
  const send = (message) => browser.runtime.sendMessage(message).catch(() => null);

  const SVG_NS = "http://www.w3.org/2000/svg";
  const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || "") || /Mac OS X/i.test(navigator.userAgent || "");
  const BYPASS_HINT = IS_MAC
    ? "⌘ / ⇧ / ⌥ + 点击走原始直链；"
    : "Ctrl / Shift / Alt + 点击走原始直链；";
  let state = {
    settings: defaultSettings(),
    speedtest: null,
    history: [],
    testing: false,
    testingSingle: false,
    testingId: null,
    testingDone: new Set(),
    frozenOrder: null
  };

  async function load() {
    const next = await send({ type: "GET_STATE" });
    if (!next) return;
    const st = next.speedtest;
    const running = !!(st && st.running);
    state = {
      ...next,
      testing: running || !!next.testing,
      testingSingle: running && !!st.single,
      testingId: running ? st.currentId || null : null,
      testingDone: new Set(Object.keys((st && st.results) || {})),
      frozenOrder: running && !st.single && Array.isArray(st.order) ? st.order : null
    };
    render();
  }

  async function update(patch) {
    const settings = await send({ type: "UPDATE_SETTINGS", patch });
    if (settings) state.settings = settings;
    render();
  }

  let updateUrl = "";
  let checkingUpdate = false;
  function showUpdateBanner(latest) {
    updateUrl = latest.url;
    $("update-text").textContent = "发现新版本 v" + latest.tag.replace(/^v/, "");
    $("update-banner").hidden = false;
  }
  async function checkForUpdate(auto) {
    if (checkingUpdate) return;
    checkingUpdate = true;
    const btn = $("update-check-btn");
    if (!auto) { btn.disabled = true; btn.textContent = "检查中…"; }
    const res = await send({ type: "CHECK_UPDATE", auto });
    if (!auto) { btn.disabled = false; btn.textContent = "检查更新"; }
    checkingUpdate = false;
    if (res && res.cached) {
      // Daily gate already satisfied: stay silent (no toast), but still show a
      // cached stable-release banner so reopening the popup cannot hide it.
      if (res.latest) showUpdateBanner(res.latest);
      return;
    }
    if (!res || !res.ok) {
      setStatus(auto ? "自动检查更新失败，可稍后手动重试" : "检查更新失败，请稍后重试", true);
      return;
    }
    if (res.latest) {
      showUpdateBanner(res.latest);
      setStatus("发现新版本 v" + res.latest.tag.replace(/^v/, ""));
    } else {
      $("update-banner").hidden = true;
      if (!auto) setStatus("已是最新版本");
    }
  }

  let toastEl = null;
  let toastTimer = null;
  function setStatus(text, isError) {
    if (!text) return;
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement("div");
      (document.body || document.documentElement).appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.className = "toast show" + (isError ? " error" : "");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
  }

  function setThemeIcon(dark) {
    const btn = $("theme-toggle");
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    if (dark) {
      const circle = document.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", "12"); circle.setAttribute("cy", "12"); circle.setAttribute("r", "4");
      const rays = document.createElementNS(SVG_NS, "path");
      rays.setAttribute("d", "M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4");
      svg.append(circle, rays);
    } else {
      const moon = document.createElementNS(SVG_NS, "path");
      moon.setAttribute("d", "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z");
      svg.appendChild(moon);
    }
    btn.replaceChildren(svg);
    btn.title = dark ? "切换到亮色主题" : "切换到暗色主题";
  }

  function applyTheme(theme) {
    const dark = theme === "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    setThemeIcon(dark);
  }

  function renderSummary() {
    const { settings } = state;
    applyTheme(settings.theme);
    $("version").textContent = "v" + (typeof GGKD_RELEASE_TAG === "string"
      ? GGKD_RELEASE_TAG : browser.runtime.getManifest().version);
    if ($("bypass-hint")) $("bypass-hint").textContent = IS_MAC
      ? "⌘ / ⇧ / ⌥ + 点击走原始直链"
      : "Ctrl / Shift / Alt + 点击走原始直链";
    if ($("bypass-help")) $("bypass-help").textContent = BYPASS_HINT;
    $("enabled").checked = settings.enabled;
    $("action").value = settings.action;
    $("sort-mode").value = settings.sortMode;
    $("action").disabled = !settings.enabled;
    $("sort-mode").disabled = !settings.enabled;
    $("add-toggle").disabled = !settings.enabled;
    $("speedtest-btn").disabled = state.testing;
    $("speedtest-btn").textContent = state.testing ? "测速中…" : "测速并优选";
    $("summary").textContent = !settings.enabled ? "已暂停" : "当前源：" + settings.selectedId;
    const phase = state.speedtest && state.speedtest.phase;
    $("measured-at").textContent = state.testing
      ? (phase === "spread" ? "正在复核波动较大的源…"
        : phase === "tiebreak" ? "正在复核最快的两条…"
        : "正在逐个测速，结果会实时显示")
      : "测速时间：" + formatTime(state.speedtest && state.speedtest.measuredAt);
  }

  function renderSources() {
    const { settings, speedtest } = state;
    const results = (speedtest && speedtest.results) || {};
    // Freeze the CURRENT displayed order during a global test (not the manual
    // source order), then re-sort once all results are in. Single-source tests
    // keep the current ranking until that row's result arrives.
    let ordered;
    if (state.testing && !state.testingSingle && state.frozenOrder) {
      const byId = new Map(settings.sources.map((s) => [s.id, s]));
      ordered = state.frozenOrder.map((id) => byId.get(id)).filter(Boolean);
    } else {
      ordered = sortSources(settings.sources, speedtest, settings.sortMode);
    }
    const fragment = document.createDocumentFragment();

    for (const source of ordered) {
      const result = results[source.id];
      const row = document.createElement("div");
      row.className = "source-item" + (source.id === settings.selectedId ? " is-selected" : "");
      row.dataset.id = source.id;

      const handle = document.createElement("span");
      handle.className = "drag-handle";
      handle.textContent = "⋮⋮";
      handle.title = "拖动排序（方向键也可调整）";
      handle.tabIndex = 0;
      handle.setAttribute("role", "button");
      handle.setAttribute("aria-label", "拖动 " + source.id + " 排序");
      handle.hidden = settings.sortMode !== "manual";

      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "accel-source";
      radio.value = source.id;
      radio.checked = source.id === settings.selectedId;
      radio.disabled = !settings.enabled;
      radio.title = "选用此源";

      const main = document.createElement("div");
      main.className = "source-main";
      main.title = source.prefix;
      const name = document.createElement("div");
      name.className = "source-name";
      name.textContent = source.id;
      const note = document.createElement("div");
      note.className = "source-note";
      note.textContent = source.note;
      main.append(name, note);

      const metric = document.createElement("div");
      metric.className = "source-metric";
      const speed = document.createElement("strong");
      const detail = document.createElement("span");
      const measuring = state.testing && source.id === state.testingId;
      const waiting = state.testing && !state.testingSingle && !state.testingDone.has(source.id);
      if (measuring || waiting) {
        const inline = document.createElement("div");
        inline.className = "metric-inline";
        const label = document.createElement("span");
        label.textContent = measuring ? "测速中" : "等待中";
        const spin = document.createElement("div");
        spin.className = "spinner" + (measuring ? "" : " is-waiting");
        spin.setAttribute("aria-label", label.textContent);
        inline.append(label, spin);
        metric.appendChild(inline);
      } else if (result && result.status === "ok") {
        speed.textContent = formatSpeed(result.speedBps);
        if (result.minBps && result.maxBps && result.maxBps > result.minBps * 1.05) {
          speed.title = "多次测速范围：" + formatSpeed(result.minBps) + "～" + formatSpeed(result.maxBps);
        }
        metric.append(speed);
      } else if (result) {
        speed.className = "error";
        speed.textContent = "失败";
        detail.textContent = result.error || "连接失败";
        metric.append(speed, detail);
      } else {
        speed.className = "muted";
        speed.textContent = "未测速";
        metric.append(speed);
      }

      const testBtn = document.createElement("button");
      testBtn.className = "test-btn";
      testBtn.type = "button";
      testBtn.textContent = "测速";
      testBtn.title = "仅测此源";
      testBtn.disabled = state.testing;

      const del = document.createElement("button");
      del.className = "del-btn";
      del.type = "button";
      del.textContent = "×";
      del.title = "删除此源";

      row.append(handle, radio, main, metric, testBtn, del);
      fragment.appendChild(row);
    }
    const list = $("source-list");
    list.replaceChildren(fragment);
  }

  function renderHistory() {
    const list = $("history-list");
    const history = state.history || [];
    if (!history.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "暂无记录";
      list.replaceChildren(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const item of history.slice(0, 5)) {
      const row = document.createElement("div");
      row.className = "history-item";
      const main = document.createElement("div");
      main.className = "history-main";
      const name = document.createElement("div");
      name.className = "history-name";
      name.textContent = fileNameFromUrl(item.originalUrl);
      name.title = item.originalUrl;
      const meta = document.createElement("div");
      meta.className = "history-meta";
      meta.textContent = item.sourceId + " · " + formatTime(item.at);
      meta.title = item.acceleratedUrl;
      main.append(name, meta);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "复制链接";
      btn.title = item.acceleratedUrl;
      btn.addEventListener("click", async () => {
        const ok = await send({ type: "COPY_TEXT", text: item.acceleratedUrl });
        btn.textContent = ok ? "已复制" : "失败";
        setStatus(ok ? "已复制加速链接" : "复制失败", !ok);
        setTimeout(() => (btn.textContent = "复制链接"), 1500);
      });
      row.append(main, btn);
      fragment.appendChild(row);
    }
    list.replaceChildren(fragment);
  }

  function render() {
    renderSummary();
    renderSources();
    renderHistory();
  }

  function bindEvents() {
    $("enabled").addEventListener("change", (e) => update({ enabled: e.target.checked }));
    $("action").addEventListener("change", (e) => update({ action: e.target.value }));
    $("sort-mode").addEventListener("change", (e) => update({ sortMode: e.target.value }));
    $("theme-toggle").addEventListener("click", () => {
      update({ theme: state.settings.theme === "dark" ? "light" : "dark" });
    });

    $("update-check-btn").addEventListener("click", () => checkForUpdate(false));
    $("update-link").addEventListener("click", (e) => {
      e.preventDefault();
      if (updateUrl) send({ type: "OPEN_URL", url: updateUrl });
    });

    if ($("export-btn")) {
      $("export-btn").addEventListener("click", async () => {
        const settings = await send({ type: "EXPORT_SETTINGS" });
        if (!settings) return setStatus("导出失败", true);
        const blob = new Blob([JSON.stringify(settings, null, 2)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "ggkd-settings.json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        setStatus("已导出配置");
      });
      $("import-btn").addEventListener("click", () => $("import-file").click());
      $("import-file").addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = "";
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          const res = await send({ type: "IMPORT_SETTINGS", data });
          if (res && res.ok) {
            await load();
            setStatus("已导入配置");
          } else {
            setStatus((res && res.error) || "配置格式不对", true);
          }
        } catch (_) {
          setStatus("配置文件无法解析", true);
        }
      });
    }

    $("add-toggle").addEventListener("click", () => {
      const form = $("add-form");
      form.hidden = !form.hidden;
      if (!form.hidden) $("source-input").focus();
      $("source-error").textContent = "";
    });
    $("add-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("source-input").value.trim();
      const note = $("note-input").value.trim();
      if (!input) return;
      const res = await send({ type: "ADD_SOURCE", input, note });
      if (!res || !res.ok) {
        $("source-error").textContent = (res && res.error) || "添加失败";
        return;
      }
      $("source-input").value = "";
      $("note-input").value = "";
      $("add-form").hidden = true;
      $("source-error").textContent = "";
      setStatus("已添加 " + res.id);
    });

    const list = $("source-list");
    list.addEventListener("change", (e) => {
      if (e.target.name === "accel-source" && e.target.value) {
        update({ selectedId: e.target.value });
      }
    });
    list.addEventListener("click", async (e) => {
      if (e.target.closest(".drag-handle")) return;
      const row = e.target.closest(".source-item");
      if (!row) return;
      if (e.target.closest(".del-btn")) {
        const res = await send({ type: "DELETE_SOURCE", id: row.dataset.id });
        if (res && !res.ok) setStatus(res.error || "删除失败", true);
        else setStatus("已删除");
        return;
      }
      if (e.target.closest(".test-btn")) {
        // Spinner shows progress; no toast for speedtest results (success or failure).
        await send({ type: "RUN_SINGLE_SPEEDTEST", id: row.dataset.id });
        await load();
        return;
      }
      // Radio clicks are handled by the change listener; row clicks must persist
      // the selection rather than only flipping the radio visual.
      if (state.settings.enabled && !e.target.matches('input[type="radio"]')) {
        if (state.settings.selectedId !== row.dataset.id) {
          await update({ selectedId: row.dataset.id });
        }
      }
    });

    async function commitOrder(ids, focusId) {
      const byId = new Map(state.settings.sources.map((s) => [s.id, s]));
      await update({
        sources: ids.map((id) => byId.get(id)).filter(Boolean),
        sortMode: "manual"
      });
      setStatus("顺序已更新");
      if (focusId) {
        const row = Array.from(list.querySelectorAll(".source-item")).find((n) => n.dataset.id === focusId);
        const handle = row && row.querySelector(".drag-handle");
        if (handle) handle.focus();
      }
    }

    // Pointer-driven drag: the grabbed row follows the pointer while siblings glide aside.
    let drag = null;
    list.addEventListener("pointerdown", (e) => {
      const handle = e.target.closest(".drag-handle");
      if (!handle || e.button !== 0 || state.settings.sortMode !== "manual") return;
      const rows = Array.from(list.querySelectorAll(".source-item"));
      const row = handle.closest(".source-item");
      const from = rows.indexOf(row);
      if (from < 0 || rows.length < 2) return;
      drag = {
        id: row.dataset.id,
        row,
        handle,
        rows,
        from,
        to: from,
        pointerId: e.pointerId,
        startY: e.clientY,
        step: row.getBoundingClientRect().height + (parseFloat(getComputedStyle(list).rowGap) || 5),
        active: false
      };
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
    });
    list.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const dy = e.clientY - drag.startY;
      if (!drag.active) {
        if (Math.abs(dy) < 4) return;
        drag.active = true;
        drag.row.classList.add("is-dragging");
        list.classList.add("is-drag-active");
      }
      e.preventDefault();
      const to = Math.max(0, Math.min(drag.rows.length - 1, drag.from + Math.round(dy / drag.step)));
      drag.to = to;
      drag.row.style.transform = "translateY(" + dy + "px) scale(1.015)";
      drag.rows.forEach((r, i) => {
        if (r === drag.row) return;
        let shift = 0;
        if (to > drag.from && i > drag.from && i <= to) shift = -drag.step;
        else if (to < drag.from && i >= to && i < drag.from) shift = drag.step;
        r.style.transform = shift ? "translateY(" + shift + "px)" : "";
      });
    });
    async function finishDrag(e, commit) {
      if (!drag || (e && e.pointerId !== drag.pointerId)) return;
      const d = drag;
      drag = null;
      try { d.handle.releasePointerCapture(d.pointerId); } catch (_) {}
      d.row.classList.remove("is-dragging");
      list.classList.remove("is-drag-active");
      if (commit && d.active && d.to !== d.from) {
        const ids = d.rows.map((r) => r.dataset.id);
        ids.splice(d.from, 1);
        ids.splice(d.to, 0, d.id);
        await commitOrder(ids);
        return;
      }
      d.rows.forEach((r) => { r.style.transform = ""; });
    }
    list.addEventListener("pointerup", (e) => finishDrag(e, true));
    list.addEventListener("pointercancel", (e) => finishDrag(e, false));
    list.addEventListener("lostpointercapture", () => finishDrag(null, false));

    list.addEventListener("keydown", async (e) => {
      const handle = e.target.closest(".drag-handle");
      if (!handle || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      if (state.settings.sortMode !== "manual") return;
      e.preventDefault();
      const ids = Array.from(list.querySelectorAll(".source-item")).map((n) => n.dataset.id);
      const id = handle.closest(".source-item").dataset.id;
      const i = ids.indexOf(id);
      const j = i + (e.key === "ArrowUp" ? -1 : 1);
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      await commitOrder(ids, id);
    });

    async function runTest() {
      if (state.testing) return;
      state.frozenOrder = sortSources(state.settings.sources, state.speedtest, state.settings.sortMode)
        .map((s) => s.id);
      state.testing = true;
      state.testingSingle = false;
      state.testingId = null;
      state.testingDone = new Set();
      renderSummary();
      renderSources();
      // No toast on completion: spinner + toolbar progress already convey status.
      await send({ type: "RUN_SPEEDTEST" });
      await load();
    }
    $("speedtest-btn").addEventListener("click", runTest);
    $("restore-btn").addEventListener("click", async () => {
      const res = await send({ type: "RESTORE_BUILTINS" });
      setStatus(res && res.ok ? "已恢复内置" : "操作失败", !(res && res.ok));
    });
    $("clear-btn").addEventListener("click", () => send({ type: "CLEAR_HISTORY" }));

    // Author reward code dialog: static local asset, no network request.
    const donateBtn = $("donate-btn");
    const donateModal = $("donate-modal");
    const donateClose = $("donate-close");
    const closeDonate = () => {
      donateModal.hidden = true;
      donateBtn.focus();
    };
    donateBtn.addEventListener("click", () => {
      donateModal.hidden = false;
      donateClose.focus();
    });
    donateClose.addEventListener("click", closeDonate);
    donateModal.addEventListener("click", (e) => {
      if (e.target === donateModal) closeDonate();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !donateModal.hidden) closeDonate();
    });

    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.history) {
        state.history = changes.history.newValue || [];
        renderHistory();
      }
      if (changes.speedtest || changes.settings) load();
    });
  }

  function maybeDailyUpdateCheck() {
    // Background enforces the 24-hour gate atomically; auto checks stay silent on success.
    return checkForUpdate(true);
  }

  bindEvents();
  load().then(maybeDailyUpdateCheck);
})();
