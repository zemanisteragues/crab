const $ = (s) => document.querySelector(s);
const nav = $("nav");
const dialog = $("dialog");
const content = $("#content");
const details = $("#details");
const connection = $("#connection");
const notice = $("#notice");
const token = location.hash.slice(1) || sessionStorage.getItem("crab-key");
if (location.hash) {
  history.replaceState(null, "", "/");
  sessionStorage.setItem("crab-key", token);
}

const paths = {
  tests: "M9 6h11M9 12h11M9 18h11M2.5 5l1.3 1.5L6 4M2.5 11l1.3 1.5L6 10M2.5 17l1.3 1.5L6 16",
  benchmarks: "M3 19h18M5 15v-5m7 5V4m7 11V8",
  history: "M3.5 11a8.5 8.5 0 1 1 1 5M3 5v6h6m3-4v5l3 2",
  moon: "M20 14a8.5 8.5 0 0 1-10-11A9 9 0 1 0 20 14Z",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  node: "m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5",
  smoke: "m13 2-10 12h8l-1 8 11-13h-9l1-7Z",
  business:
    "M4 7h16a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 4 7ZM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12q9 4 18 0m-9 0v3",
  integration: "M4 3h6v6H4zM14 15h6v6h-6zM10 6h5a2 2 0 0 1 2 2v4m-3 6H9a2 2 0 0 1-2-2v-4",
  ui: "M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Zm-2 5h20M9 21h6M12 18v3",
  checks: "M3 18a10 10 0 1 1 18 0H3Zm9-4 4-5M7 10l.3.3",
  openclaw: "m12 2 8 3v7q0 6-8 10-8-4-8-10V5l8-3Zm-4 10 3 3 5-6",
  play: "M6 4.7q0-1.4 1.4-.7l12 7.1q1.4.9 0 1.8L7.4 20q-1.4.7-1.4-.7Z",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  right: "m9 5 7 7-7 7",
  down: "m6 9 6 6 6-6",
  passed: "m5 12 4.5 4.5L19 7",
  failed: "m6 6 12 12M18 6 6 18",
  cancelled: "M5 12h14",
  running: "M20 12a8 8 0 1 1-8-8",
  imported: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  terminal: "m4 6 6 6-6 6m8 0h8",
  chart: "M3 5v15h18M7 14l4-5 4 3 6-8",
};
function icon(name) {
  return `<svg class="icon ${name === "running" ? "spin" : ""}" aria-hidden="true" viewBox="0 0 24 24" fill="${name === "play" ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[name] || paths.benchmarks}"/></svg>`;
}
const escapeText = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const pages = { tests: "Test suites", benchmarks: "Benchmarks", history: "Run history" };
const names = {
  "ui.chat": "Browser chat",
  "gateway.start": "Gateway startup",
  "gateway.memoryRead": "Memory read",
  "gateway.deniedTool": "Denied tool",
  "cli.chat": "CLI chat",
  "cli.receipts": "32 receipts",
  "cli.budgetStop": "Budget stop",
};
const labels = {
  passed: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
  running: "Running",
  cancelling: "Stopping",
  imported: "Imported",
};
const active = (run) => run && ["running", "cancelling"].includes(run.status);
const duration = (ms) =>
  ms < 1000
    ? `${Math.round(ms)} ms`
    : ms < 60000
      ? `${(ms / 1000).toFixed(1)} s`
      : `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
const ms = (value) =>
  value == null ? "—" : value.toLocaleString("en-US", { maximumFractionDigits: 1 }) + " ms";
const date = (time) =>
  new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
function relative(time) {
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (minutes < 1) {
    return "Just now";
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  if (minutes < 1440) {
    return `${Math.floor(minutes / 60)} hr ago`;
  }
  return date(time);
}
let state;
let page = "tests";
let chosen;
let samples = 5;
let metric = "ui.chat";
let detailMetric;
let filter = "all";
let busy = false;
let snapshot;
let serial = 0;
const suite = (id) => state.suites.find((s) => s.id === id);
const last = (id) => state.runs.find((r) => r.suite === id);
const job = () => state.runs.find(active);
const slower = (run) => Boolean(run?.comparison?.regressions?.length);
const option = (value, label, selected) =>
  `<option value="${value}" ${selected === value ? "selected" : ""}>${label}</option>`;

function status(run) {
  if (!run) {
    return '<span class="muted">Not run</span>';
  }
  if (slower(run)) {
    return '<span class="status failed">Regression</span>';
  }
  const name = Object.hasOwn(labels, run.status) ? run.status : "failed";
  return `<span class="status ${name}">${icon(name === "cancelling" ? "running" : name)}${labels[name]}</span>`;
}
function elapsed(run) {
  if (!run || run.status === "imported") {
    return "—";
  }
  return active(run)
    ? `<span data-clock="${Number(run.startedAt)}">${duration(Date.now() - run.startedAt)}</span>`
    : duration(run.finishedAt - run.startedAt);
}
function button(item, primary = false) {
  if (!item) {
    return "";
  }
  const current = job();
  const running = current?.suite === item.id;
  const text = running
    ? "View run"
    : primary
      ? `Run ${item.id === "node" ? "Crab suite" : "benchmarks"}`
      : "Run";
  return `<button class="action ${primary ? "primary" : ""}" ${running ? `data-open="${escapeText(current.id)}"` : `data-run="${item.id}" aria-label="Run ${escapeText(item.name)}"`} ${current && !running ? "disabled" : ""}>${icon(running ? "running" : "play")}${text}</button>`;
}
function suiteLabel(item) {
  const key = item.id.replace("bench-", "").replace("gateway", "integration");
  return `<div class="label"><span class="tile ${key}">${icon(key)}</span><div><strong>${escapeText(item.name)}</strong><small>${escapeText(item.description)}</small></div></div>`;
}
function hero(subtitle, actions) {
  return `<div class="hero"><div><h1>${pages[page]}</h1><p>${subtitle}</p></div><div class="actions">${actions}</div></div>`;
}
function progress(run) {
  const total = suite(run.suite).total;
  const n = run.passed + run.failed + run.skipped;
  if (!total || !n) {
    return '<div class="progress unknown"><div></div></div>';
  }
  const amount = Math.min((n / total) * 100, 100);
  return `<div class="progress"><div style="width:${amount}%"></div></div>`;
}
function live() {
  const run = job();
  if (!run) {
    return "";
  }
  return `<button class="live" data-open="${escapeText(run.id)}">${icon("running")}<b>${escapeText(suite(run.suite).name)}</b>${progress(run)}${elapsed(run)} ${icon("right")}</button>`;
}
function suiteRow(item) {
  const group = last("node");
  const own = last(item.id);
  const covered =
    ["smoke", "business", "integration", "ui"].includes(item.id) &&
    group?.status === "passed" &&
    group.passed === suite("node").total &&
    (!own || own.startedAt < group.startedAt);
  const recent = covered ? group : own;
  const result = recent
    ? `<button class="inspect" title="${covered ? "Included in the full Crab suite" : "Inspect last run"}" data-open="${escapeText(recent.id)}">${status(recent)}</button>`
    : status();
  return `<div class="suite-row">${suiteLabel(item)}<div class="result">${result}</div><span class="time">${covered ? "In suite" : elapsed(recent)}</span>${button(item)}</div>`;
}
function runRow(run, compact = false) {
  const item = suite(run.suite);
  const count =
    run.status === "imported"
      ? `${run.runs} samples`
      : run.failed
        ? `${run.failed} failed`
        : `${run.passed} passed`;
  return `<button class="run-row ${compact ? "compact" : ""}" aria-label="View run" data-open="${escapeText(run.id)}">
    <span class="run-icon ${run.status}">${icon(item.kind === "benchmark" ? "chart" : item.id)}</span>
    <span class="run-title"><strong>${escapeText(item.name)}</strong><small>${compact ? relative(run.startedAt) : date(run.startedAt)}</small></span>
    ${compact ? "" : `<span class="count">${count}</span><span class="time">${elapsed(run)}</span>`}
    ${status(run)} ${icon("right")}</button>`;
}
function recentRuns() {
  const recent = state.runs.slice(0, 3);
  return `<section class="card"><div class="card-head"><h2>Recent runs</h2>
    <button class="link" data-page="history">View all ${icon("arrow")}</button></div>
    ${recent.length ? recent.map((run) => runRow(run, true)).join("") : '<p class="empty">Completed runs will appear here.</p>'}</section>`;
}
function metrics() {
  return Object.keys(names).flatMap((key) => {
    const run = state.runs.find((r) => r.report?.results[key]);
    return run ? [{ key, run, row: run.report.results[key] }] : [];
  });
}
function delta(change) {
  if (!Number.isFinite(change)) {
    return "";
  }
  return `<span title="Median change since the previous matching report" class="delta ${change > 0 ? "slower" : "faster"}">${change > 0 ? "+" : ""}${change.toFixed(1)}%</span>`;
}
function plot(values, gradient = "fade") {
  const w = 420,
    h = 128,
    l = 46,
    r = 12;
  const low = Math.min(...values),
    high = Math.max(...values);
  const step = Math.max(1, Math.ceil((high - low) / 3));
  const unit = 10 ** Math.floor(Math.log10(step));
  const tick = Math.ceil(step / unit) * unit;
  const base = Math.max(0, Math.floor(low / tick) * tick);
  const top = base + 4 * tick;
  const points = values.map((v, i) => [
    l + (values.length === 1 ? 0.5 : i / (values.length - 1)) * (w - l - r),
    10 + ((top - v) / (top - base)) * h,
  ]);
  const path = points.map(([x, y], i) => `${i ? "L" : "M"}${x},${y}`).join("");
  const grid = Array.from(
    { length: 5 },
    (_, i) =>
      `<path class="gridline" d="M${l},${10 + (i * h) / 4}H${w - r}"/><text x="${l - 8}" y="${13.5 + (i * h) / 4}" text-anchor="end">${top - i * tick}</text>`,
  ).join("");
  const dots = points
    .map(
      ([x, y], i) =>
        `<circle cx="${x}" cy="${y}" r="${values.length < 10 || i === values.length - 1 ? 3.7 : 2.3}"><title>Sample ${i + 1} · ${ms(values[i])}</title></circle>`,
    )
    .join("");
  const axisLabels = points
    .map(([x], i) =>
      i === 0 ||
      i === values.length - 1 ||
      ((i + 1) % Math.ceil(values.length / 5) === 0 && values.length - i > 1)
        ? `<text x="${x}" y="158" text-anchor="middle">${i + 1}</text>`
        : "",
    )
    .join("");
  return `<svg class="plot" viewBox="0 0 ${w} 165" role="img" aria-label="Latency in milliseconds over ${values.length} samples, from ${ms(low)} to ${ms(high)}">
    <defs><linearGradient id="${gradient}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".25"/><stop offset="1" stop-color="currentColor" stop-opacity=".02"/></linearGradient></defs>
    ${grid}<path fill="url(#${gradient})" d="${path}V${10 + h}H${points[0][0]}Z"/><path d="${path}" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    ${dots}${axisLabels}</svg>`;
}
function chart() {
  const rows = metrics();
  const selected = rows.find((m) => m.key === metric) || rows[0];
  const title =
    page === "tests"
      ? `<button class="link" data-page="benchmarks">View benchmarks ${icon("arrow")}</button>`
      : "";
  if (!selected) {
    return `<section class="card"><div class="card-head"><h2>Latency</h2>${title}</div><div class="empty">${icon("chart")}<strong>No measurements yet</strong><p>Run a benchmark to chart response times.</p></div></section>`;
  }
  const { key, row, run } = selected;
  return `<section class="card chart"><div class="card-head"><h2>Latency</h2>${title}</div>
    <div class="chart-tools"><label class="picker"><select id="metric" aria-label="Chart workload">${rows.map((m) => option(m.key, names[m.key], key)).join("")}</select>${icon("down")}</label><span>${row.samplesMs.length} sample${row.samplesMs.length === 1 ? "" : "s"}</span></div>
    <div class="stats"><div><strong>${ms(row.medianMs)}</strong>${delta(run.comparison?.percentChange?.[key]?.medianMs)}<small>Median</small></div>
    <div><strong>${ms(row.p95Ms ?? row.maxMs)}</strong><small>${row.p95Ms == null ? "Maximum" : "95th percentile"}</small></div></div>
    ${plot(row.samplesMs)}</section>`;
}
function testsPage() {
  const items = state.suites.filter((s) => s.kind === "test" && s.id !== "node");
  const combined = last("node");
  return (
    hero("Run individual checks or all 23 tests in the Crab suite.", button(suite("node"), true)) +
    live() +
    `<div class="columns"><div class="card suites">
    <div class="suite-row headings"><span>Suite</span><span>Last result</span><span>Duration</span></div>
    ${items.map(suiteRow).join("")}
    ${suite("node") ? `<div class="combined">${suiteLabel(suite("node"))}${combined ? `<button class="link" data-open="${escapeText(combined.id)}">${status(combined)} ${icon("right")}</button>` : '<span class="muted">23 tests</span>'}</div>` : ""}
    </div><aside>${chart()}${recentRuns()}</aside></div>`
  );
}
function measurements(rows, detail = false) {
  return `<div class="measurements"><div class="measure headings"><span>Workload</span><span>Median</span><span>P95</span><span>Samples</span></div>
    ${rows
      .map(
        ({
          key,
          row,
        }) => `<div class="measure">${detail ? `<strong>${names[key]}</strong>` : `<button class="link" data-metric="${key}">${names[key]}</button>`}
    <span>${ms(row.medianMs)}</span><span>${ms(row.p95Ms)}</span><span>${row.samplesMs.length}</span></div>`,
      )
      .join("")}</div>`;
}
function benchmarksPage() {
  const options = [1, 5, 20]
    .map((n) => option(n, `${n} sample${n === 1 ? "" : "s"}`, samples))
    .join("");
  const actions = `<label class="picker bordered"><select id="samples" aria-label="Samples per workload">${options}</select>${icon("down")}</label>${button(suite("bench-all"), true)}`;
  const workloads = state.suites.filter(
    (item) => item.kind === "benchmark" && item.id !== "bench-all",
  );
  const rows = metrics();
  return (
    hero("Measure local performance with a scripted model.", actions) +
    live() +
    `<div class="columns bench"><div class="card workloads"><div class="card-head"><h2>Benchmark suites</h2></div>
    ${workloads.map((item) => `<div class="workload">${suiteLabel(item)}${button(item)}</div>`).join("")}
    <p>Use 20 samples to measure p95. Changes compare runs with matching settings on this host.</p></div>${chart()}</div>
    ${rows.length ? `<section class="card latest"><div class="card-head"><h2>Latest measurements</h2><span class="muted">By workload</span></div>${measurements(rows)}</section>` : ""}`
  );
}
function historyPage() {
  const rows = state.runs.filter(
    (r) =>
      filter === "all" ||
      r.status === filter ||
      suite(r.suite).kind === filter ||
      (filter === "slower" && slower(r)),
  );
  const filters = {
    all: "All runs",
    test: "Tests",
    benchmark: "Benchmarks",
    failed: "Failed",
    slower: "Regressions",
    cancelled: "Cancelled",
  };
  return (
    hero(
      "Review the last 30 runs and imported benchmark reports.",
      `<label class="picker bordered"><select aria-label="Filter runs" id="filter">${Object.entries(
        filters,
      )
        .map(([k, v]) => option(k, v, filter))
        .join("")}</select>${icon("down")}</label>`,
    ) +
    `<section class="card history">${rows.length ? rows.map((r) => runRow(r)).join("") : '<p class="empty">No matching runs yet.</p>'}</section>`
  );
}
function showDetails() {
  const run = state.runs.find((r) => r.id === chosen);
  if (!run) {
    dialog.close();
    return;
  }
  const item = suite(run.suite);
  const lines = run.logs.map((line) => {
    const kind = /^([✖×]|Error|FAIL|AssertionError)/.test(line)
      ? "error"
      : /^[✓✔]/.test(line)
        ? "ok"
        : "";
    return `<div class="${kind}">${escapeText(line)}</div>`;
  });
  const before = $(".console");
  const follow = !before || before.scrollTop + before.clientHeight >= before.scrollHeight - 18;
  const position = before?.scrollTop;
  const rows = run.report
    ? Object.entries(run.report.results).map(([key, row]) => ({ key, row }))
    : [];
  const selected = rows.find((m) => m.key === detailMetric) || rows[0];
  const previous =
    run.comparison?.regressions.map((label) => {
      const [key, field] = label.split(" ");
      return names[key] + " " + (field === "medianMs" ? "median" : "p95");
    }) || [];
  const running = active(run);
  const controls = running
    ? `<button class="action danger" data-cancel="${escapeText(run.id)}" ${run.status === "cancelling" ? "disabled" : ""}>Cancel run</button>`
    : `<button class="action" data-download>${icon("download")}Save JSON</button>${button(item)}`;
  details.innerHTML = `<div class="detail-head"><h2 id="run-name">${escapeText(item.name)}</h2>${status(run)}</div>
    <p>${date(run.startedAt)} ${run.status !== "imported" ? ` · ${elapsed(run)}` : ""}${run.runs ? ` · ${run.runs} sample${run.runs === 1 ? "" : "s"} per workload` : ""}</p>
    ${running ? progress(run) : ""}
    ${run.status !== "imported" ? `<div class="counts"><b>${run.passed} passed</b><b>${run.failed} failed</b><span>${run.skipped} skipped</span>${run.code != null ? `<span>Exit ${Number(run.code)}</span>` : ""}</div>` : ""}
    ${previous.length ? `<div class="warning">At least 20% slower than the previous matching run · ${escapeText(previous.join(", "))}</div>` : ""}
    ${
      selected
        ? `<div class="chart-tools"><label class="picker"><select aria-label="Saved workload" id="detailMetric">${rows.map((m) => option(m.key, names[m.key], selected.key)).join("")}</select>${icon("down")}</label>
    <span>Median ${ms(selected.row.medianMs)}${delta(run.comparison?.percentChange?.[selected.key]?.medianMs)}</span></div>
    ${plot(selected.row.samplesMs, "detail-gradient")}${measurements(rows, true)}`
        : ""
    }
    ${run.status !== "imported" ? `<div class="console" tabindex="0" role="log" aria-label="Run output">${lines.join("") || (running ? "Starting the local runner…" : "No additional output.")}</div>` : ""}
    <div class="actions">${controls}</div>`;
  const next = $(".console");
  if (next) {
    next.scrollTop = follow && running ? next.scrollHeight : position || 0;
  }
}

function render() {
  for (const el of nav.children) {
    el.setAttribute("aria-current", el.dataset.page === page ? "page" : "false");
  }
  content.innerHTML = { tests: testsPage, benchmarks: benchmarksPage, history: historyPage }[
    page
  ]();
  if (dialog.open) {
    showDetails();
  }
}
function inspect(id) {
  chosen = id;
  detailMetric = undefined;
  showDetails();
  if (!dialog.open) {
    dialog.showModal();
  }
}
function navigate(next) {
  page = next;
  if (page === "history") {
    filter = "all";
  }
  render();
  window.scrollTo(0, 0);
}
function message(text) {
  notice.textContent = text || "";
  notice.hidden = !text;
}
async function request(path, body) {
  if (busy) {
    return;
  }
  const id = ++serial;
  if (body) {
    busy = true;
  }
  try {
    const result = await fetch(`/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    const text = await result.text();
    if (id !== serial) {
      return;
    }
    const data = JSON.parse(text);
    if (!result.ok) {
      if (result.status === 401) {
        throw new Error("Open the private link from your current Crab Test Lab session.");
      }
      if (body && result.status < 500) {
        message(data.error);
        return;
      }
      throw new Error("The dashboard is unavailable.");
    }
    const changed = snapshot !== text || connection.dataset.status === "offline";
    state = data;
    snapshot = text;
    connection.dataset.status = job() ? "active" : "ready";
    connection.textContent = job() ? "Running" : "Runner ready";
    if (changed || body) {
      message(data.warning);
      render();
    }
    if (path === "run") {
      inspect(state.runs[0].id);
      clearTimeout(timer);
      timer = setTimeout(poll, 400);
    }
  } catch (err) {
    if (id !== serial) {
      return;
    }
    connection.dataset.status = "offline";
    connection.textContent = "Disconnected";
    message(
      err.message.startsWith("Open the private")
        ? err.message
        : "Connection lost. Check that Crab Test Lab is running.",
    );
    if (!state) {
      content.innerHTML = "";
    }
  } finally {
    if (body) {
      busy = false;
    }
  }
}
function theme(name) {
  document.documentElement.dataset.theme = name;
  $("#theme").innerHTML = icon(name === "dark" ? "sun" : "moon");
  localStorage.setItem("crab-theme", name);
}
function download(run) {
  const data = new Blob([JSON.stringify(run.report || run, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(data);
  a.download = `crab-${run.suite}-${run.startedAt}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
nav.innerHTML = Object.entries(pages)
  .map(([key, title]) => `<button data-page="${key}">${icon(key)}${title}</button>`)
  .join("");
theme(localStorage.getItem("crab-theme") === "dark" ? "dark" : "light");
$("#theme").addEventListener("click", () =>
  theme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"),
);
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) {
    dialog.close();
  }
});
document.addEventListener("click", (event) => {
  const el = event.target.closest("button");
  if (!el || !state) {
    return;
  }
  const data = el.dataset;
  if (data.page) {
    navigate(data.page);
  }
  if (data.open) {
    inspect(data.open);
  }
  if (data.metric) {
    metric = data.metric;
    render();
    window.scrollTo(0, 0);
  }
  if (data.cancel) {
    void request("cancel", { id: data.cancel });
  }
  if (data.run) {
    const body = { suite: data.run };
    if (suite(data.run).kind === "benchmark") {
      body.runs = dialog.open ? state.runs.find((r) => r.id === chosen)?.runs || samples : samples;
      if (![1, 5, 20].includes(body.runs)) {
        body.runs = samples;
      }
    }
    void request("run", body);
  }
  if (data.download !== undefined) {
    download(state.runs.find((r) => r.id === chosen));
  }
});
document.addEventListener("change", ({ target }) => {
  if (target.id === "detailMetric") {
    detailMetric = target.value;
  }
  if (target.id === "metric") {
    metric = target.value;
  }
  if (target.id === "samples") {
    samples = Number(target.value);
  }
  if (target.id === "filter") {
    filter = target.value;
  }
  render();
  document.getElementById(target.id)?.focus({ preventScroll: true });
});
setInterval(() => {
  for (const span of document.querySelectorAll("[data-clock]")) {
    span.textContent = duration(Date.now() - Number(span.dataset.clock));
  }
}, 1000);
let timer;
async function poll() {
  await request("state");
  clearTimeout(timer);
  timer = setTimeout(poll, state && job() ? 650 : 3500);
}
void poll();
