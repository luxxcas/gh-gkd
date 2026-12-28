/* Popup and options UI. */
(() => {
  "use strict";

  const {
    defaultSettings,
    sortSources,
    formatSpeed,
    formatBytes,
    formatTime,
    fileNameFromUrl
  } = GHAccel;

  const $ = (id) => document.getElementById(id);
  const send = (message) => browser.runtime.sendMessage(message).catch(() => null);
  let state = {
    settings: defaultSettings(),
    speedtest: null,
    history: [],
    testing: false,
    testingId: null,
    testingDone: new Set()
  };

  async function load() {
    const { testingId, testingDone } = state;
    const next = await send({ type: "GET_STATE" });
    if (next) state = { ...next, testingId, testingDone };
    render();
  }

  async function update(patch) {
    const settings = await send({ type: "UPDATE_SETTINGS", patch });
    if (settings) state.settings = settings;
    render();
  }

  function setStatus(text, isError) {
    $("status").textContent = text;
    $("status").className = "status" + (isError ? " error-text" : "");
  }

  function renderSummary() {
    const { settings } = state;
    $("enabled").checked = settings.enabled;
    $("action").value = settings.action;
    $("sort-mode").value = settings.sortMode;
    $("action").disabled = !settings.enabled;
    $("sort-mode").disabled = !settings.enabled;
    $("add-toggle").disabled = !settings.enabled;
    $("speedtest-btn").disabled = !settings.enabled || state.testing;
    $("speedtest-btn").textContent = state.testing ? "测速中…" : "测速优选";
    $("summary").textContent = !settings.enabled ? "已暂停" : "当前源：" + settings.selectedId;
    $("measured-at").textContent = "测速时间：" + formatTime(state.speedtest && state.speedtest.measuredAt);
  }

  function renderSources() {
    const { settings, speedtest } = state;
    const results = (speedtest && speedtest.results) || {};
    const ordered = sortSources(settings.sources, speedtest, settings.sortMode);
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
      if (state.testing && source.id === state.testingId) {
        const spin = document.createElement("div");
        spin.className = "spinner";
        spin.setAttribute("aria-label", "测速中");
        detail.textContent = "测速中";
        metric.append(spin, detail);
      } else if (state.testing && !state.testingDone.has(source.id)) {
        speed.className = "muted";
        speed.textContent = "--";
        detail.textContent = "等待中";
        metric.append(speed, detail);
      } else if (result && result.status === "ok") {
        speed.textContent = (result.approximate ? "≈ " : "") + formatSpeed(result.speedBps);
        detail.textContent = formatBytes(result.bytes);
        metric.title = "测 " + (result.rounds || 1) + " 轮取中位 · 采样 " + formatBytes(result.bytes) +
          (result.spread ? " · 波动 " + result.spread + " 倍" : "");
        metric.append(speed, detail);
      } else if (result) {
        speed.className = "error";
        speed.textContent = "失败";
        detail.textContent = result.error || "连接失败";
        metric.append(speed, detail);
      } else {
        speed.className = "muted";
        speed.textContent = "未测速";
        detail.textContent = "";
        metric.append(speed, detail);
      }

      const del = document.createElement("button");
      del.className = "del-btn";
      del.type = "button";
      del.textContent = "×";
      del.title = "删除此源";

      row.append(handle, radio, main, metric, del);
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
      btn.textContent = "复制";
      btn.addEventListener("click", async () => {
        const ok = await send({ type: "COPY_TEXT", text: item.acceleratedUrl });
        btn.textContent = ok ? "已复制" : "失败";
        setTimeout(() => (btn.textContent = "复制"), 1500);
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
      if (e.target.name === "accel-source") update({ selectedId: e.target.value });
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
      if (state.settings.enabled) {
        const radio = row.querySelector('input[type="radio"]');
        if (radio && !radio.checked) radio.checked = true;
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

    browser.runtime.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.type === "SPEEDTEST_PROGRESS") {
        state.testing = true;
        state.testingId = msg.id;
        setStatus("测速中 " + msg.index + "/" + msg.total + " · " + msg.id);
        renderSources();
      } else if (msg.type === "SPEEDTEST_RESULT") {
        if (!state.speedtest) state.speedtest = { results: {}, measuredAt: null };
        if (!state.speedtest.results) state.speedtest.results = {};
        state.speedtest.results[msg.id] = msg.result;
        state.testingDone.add(msg.id);
        renderSources();
      }
    });

    async function runTest() {
      if (state.testing) return;
      state.testing = true;
      state.testingId = null;
      state.testingDone = new Set();
      setStatus("开始测速…");
      renderSummary();
      renderSources();
      const res = await send({ type: "RUN_SPEEDTEST" });
      state.testing = false;
      state.testingId = null;
      state.testingDone = new Set();
      if (res && res.speedtest) {
        const winner = res.settings && res.settings.selectedId;
        const record = winner && res.speedtest.results[winner];
        const metric = record && record.status === "ok" ? formatSpeed(record.speedBps) : null;
        setStatus(
          metric ? "已优选 " + winner + "（" + metric + "）" : "全部超时 · 可检查代理分流或稍后重试",
          !metric
        );
      } else {
        setStatus("测速失败，请重试", true);
      }
      await load();
    }
    $("speedtest-btn").addEventListener("click", runTest);
    $("restore-btn").addEventListener("click", async () => {
      const res = await send({ type: "RESTORE_BUILTINS" });
      setStatus(res && res.ok ? "已恢复内置" : "操作失败", !(res && res.ok));
    });
    $("clear-btn").addEventListener("click", () => send({ type: "CLEAR_HISTORY" }));

    browser.storage.onChanged.addListener(() => load());
  }

  bindEvents();
  load();
})();
