/* Popup and options UI. */
(() => {
  "use strict";

  const {
    defaultSettings,
    sortSources,
    formatSpeed,
    formatLatency,
    formatTime,
    fileNameFromUrl
  } = GHAccel;

  const $ = (id) => document.getElementById(id);
  const send = (message) => browser.runtime.sendMessage(message).catch(() => null);
  let state = { settings: defaultSettings(), speedtest: null, history: [], testing: false };
  let draggedId = null;

  async function load() {
    const next = await send({ type: "GET_STATE" });
    if (next) state = next;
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
    $("speedtest-full-btn").disabled = !settings.enabled || state.testing;
    $("speedtest-btn").textContent = state.testing ? "测速中…" : "轻量测速";
    $("speedtest-full-btn").textContent = state.testing ? "测速中…" : "吞吐测速";
    $("summary").textContent = !settings.enabled ? "已暂停" : "当前源：" + settings.selectedId;
    const st = state.speedtest;
    $("measured-at").textContent = "测速：" + formatTime(st && st.measuredAt) +
      (st && st.mode === "throughput" ? "（吞吐）" : st && st.mode === "light" ? "（轻量）" : "");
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
      handle.title = "拖动排序";
      handle.draggable = settings.sortMode === "manual";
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
      if (result && result.status === "ok" && result.mode === "light") {
        speed.textContent = formatLatency(result.latencyMs);
        detail.textContent = "延迟";
      } else if (result && result.status === "ok") {
        speed.textContent = formatSpeed(result.speedBps);
        detail.textContent = formatLatency(result.latencyMs) + " · " + (result.durationMs / 1000).toFixed(1) + "s";
      } else if (result) {
        speed.className = "error";
        speed.textContent = "失败";
        detail.textContent = result.error || "连接失败";
      } else {
        speed.className = "muted";
        speed.textContent = "未测速";
        detail.textContent = "";
      }
      metric.append(speed, detail);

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

    list.addEventListener("dragstart", (e) => {
      const handle = e.target.closest(".drag-handle");
      if (!handle) return e.preventDefault();
      draggedId = handle.closest(".source-item").dataset.id;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", draggedId);
      handle.closest(".source-item").classList.add("dragging");
    });
    list.addEventListener("dragover", (e) => {
      const row = e.target.closest(".source-item");
      if (!draggedId || !row || row.dataset.id === draggedId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      list.querySelectorAll(".drag-over").forEach((n) => n.classList.remove("drag-over"));
      row.classList.add("drag-over");
    });
    list.addEventListener("drop", async (e) => {
      const row = e.target.closest(".source-item");
      if (!draggedId || !row || row.dataset.id === draggedId) return;
      e.preventDefault();
      const ids = Array.from(list.querySelectorAll(".source-item")).map((n) => n.dataset.id);
      const from = ids.indexOf(draggedId);
      const to = ids.indexOf(row.dataset.id);
      if (from < 0 || to < 0) return;
      ids.splice(from, 1);
      ids.splice(to, 0, draggedId);
      const byId = new Map(state.settings.sources.map((s) => [s.id, s]));
      await update({
        sources: ids.map((id) => byId.get(id)).filter(Boolean),
        sortMode: "manual"
      });
      setStatus("顺序已更新");
    });
    list.addEventListener("dragend", () => {
      draggedId = null;
      list.querySelectorAll(".dragging,.drag-over").forEach((n) => n.classList.remove("dragging", "drag-over"));
    });

    async function runTest(mode) {
      if (state.testing) return;
      state.testing = true;
      setStatus("测速中，串行检测各源…");
      renderSummary();
      const res = await send({ type: "RUN_SPEEDTEST", mode });
      state.testing = false;
      if (res && res.speedtest) {
        const winner = res.settings && res.settings.selectedId;
        const record = winner && res.speedtest.results[winner];
        const metric = record && record.status === "ok"
          ? (record.mode === "light" ? formatLatency(record.latencyMs) : formatSpeed(record.speedBps))
          : null;
        setStatus(metric ? "已优选 " + winner + "（" + metric + "）" : "无可用源，请检查网络", !metric);
      } else {
        setStatus("测速失败，请重试", true);
      }
      await load();
    }
    $("speedtest-btn").addEventListener("click", () => runTest("light"));
    $("speedtest-full-btn").addEventListener("click", () => runTest("throughput"));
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
