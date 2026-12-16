const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const CHIP = {
  REAL: "chip-real",
  FLAKY: "chip-flaky",
  ORDER_DEPENDENT: "chip-order",
  UNREPRODUCIBLE: "chip-unrepro"
};

const SEVERITY = { HIGH: "finding-high", MEDIUM: "finding-medium", LOW: "finding-low" };

function esc(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return map[character];
  });
}

function chip(label, className) {
  return `<span class="chip ${className}">${esc(label)}</span>`;
}

function duration(ms) {
  if (!Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function pct(value) {
  const num = Number(value);
  return Number.isFinite(num) ? `${(num * 100).toFixed(1)}%` : "—";
}

async function fetchJson(path) {
  const response = await fetch(path, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.json();
}

function errorInto(element, message) {
  element.innerHTML = `<p class="muted">Could not load data: ${esc(message)}</p>`;
}

/* Theme ------------------------------------------------------------------ */

const themeButton = $("#theme-toggle");
const root = document.documentElement;

function paintThemeButton() {
  themeButton.textContent = root.dataset.theme === "dark" ? "Light" : "Dark";
  themeButton.setAttribute(
    "aria-label",
    root.dataset.theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
  );
}

themeButton.addEventListener("click", () => {
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
  localStorage.setItem("signal-theme", root.dataset.theme);
  paintThemeButton();
});

paintThemeButton();

/* Copy buttons ----------------------------------------------------------- */

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
  }
}

for (const button of $$("[data-copy]")) {
  button.addEventListener("click", async () => {
    await copyText(button.dataset.copy ?? "");
    const previous = button.textContent;
    button.textContent = "Copied";
    button.classList.add("is-copied");
    setTimeout(() => {
      button.textContent = previous;
      button.classList.remove("is-copied");
    }, 1400);
  });
}

/* Replay ----------------------------------------------------------------- */

const replay = {
  trace: null,
  index: 0,
  timer: null,
  playing: false
};

function stopPlayback() {
  if (replay.timer !== null) clearInterval(replay.timer);
  replay.timer = null;
  replay.playing = false;
  const play = $("#replay-play");
  if (play) play.textContent = "Play";
}

function renderStep(index) {
  if (!replay.trace) return;
  const steps = replay.trace.steps;
  const step = steps[index];
  if (!step) return;

  replay.index = index;

  $("#replay-tool").textContent = step.tool;
  $("#replay-duration").textContent = duration(step.durationMs);
  $("#replay-step-title").textContent = step.title;
  $("#replay-detail").textContent = step.detail;

  for (const button of $$("#replay-steps .step-button")) {
    button.classList.toggle("is-active", Number(button.dataset.index) === index);
  }

  const body = $("#replay-body");
  const foot = $("#replay-foot");
  body.innerHTML = "";
  foot.innerHTML = "";

  if (step.tests) {
    body.innerHTML = `<ul class="test-list">${step.tests
      .map((test) => {
        const kind = test.class ?? "failed";
        const frac =
          test.rIso !== undefined && test.rSuite !== undefined
            ? `${test.rIso.toFixed(2)} iso · ${test.rSuite.toFixed(2)} suite`
            : "";
        return `<li class="test-row">
          <div class="test-main">
            <span class="test-name" title="${esc(test.name)}">${esc(test.name)}</span>
            <span class="test-evidence">${esc(test.evidence ?? (test.status === "failed" ? "failing" : ""))}</span>
          </div>
          <div class="test-side">
            ${frac ? `<span class="frac">${esc(frac)}</span>` : ""}
            ${chip(kind, CHIP[kind] ?? "chip-failed")}
          </div>
        </li>`;
      })
      .join("")}</ul>`;
  }

  if (step.findings) {
    body.innerHTML = `<ul class="finding-list">${step.findings
      .map(
        (finding) => `<li class="finding ${SEVERITY[finding.severity] ?? ""}">
          <div class="finding-head">
            ${chip(finding.severity, finding.severity === "HIGH" ? "chip-high" : finding.severity === "MEDIUM" ? "chip-medium" : "chip-low")}
            <code>${esc(finding.rule)}</code>
            <span class="muted">${esc(finding.file)}:${esc(finding.line)}</span>
          </div>
          <p class="evidence">${esc(finding.evidence)}</p>
        </li>`
      )
      .join("")}</ul>`;
  }

  if (step.quarantined) {
    body.innerHTML = `<ul class="quarantine-list">${step.quarantined
      .map(
        (entry) => `<li>${chip(entry.class, CHIP[entry.class] ?? "chip-unrepro")}<span>${esc(entry.test)}</span></li>`
      )
      .join("")}</ul>`;
  }

  if (step.verdict) {
    const counts = step.counts
      ? `<div class="finding-head" style="margin-top:12px">${Object.entries(step.counts)
          .map(([kind, value]) => chip(`${kind} ${value}`, CHIP[kind] ?? "chip-failed"))
          .join("")}</div>`
      : "";
    body.innerHTML = `<div class="verdict verdict-${esc(step.verdict)}">
      <strong>${esc(step.verdict.toUpperCase())}</strong>
      <p class="muted">${esc(step.summary ?? "")}</p>
      ${counts}
      ${
        step.sections
          ? `<ul>${step.sections.map((section) => `<li>${esc(section)}</li>`).join("")}</ul>`
          : ""
      }
    </div>`;
  }

  $("#replay-progress").style.width = `${((index + 1) / steps.length) * 100}%`;
  $("#replay-range").value = String(index);
  $("#replay-prev").disabled = index === 0;
  $("#replay-next").disabled = index === steps.length - 1;
  $("#replay-play").textContent = replay.playing ? "Pause" : "Play";
}

function stepBy(delta) {
  if (!replay.trace) return;
  stopPlayback();
  const next = Math.min(Math.max(replay.index + delta, 0), replay.trace.steps.length - 1);
  renderStep(next);
}

$("#replay-prev").addEventListener("click", () => stepBy(-1));
$("#replay-next").addEventListener("click", () => stepBy(1));

$("#replay-play").addEventListener("click", () => {
  if (!replay.trace) return;
  if (replay.playing) {
    stopPlayback();
    return;
  }
  if (replay.index >= replay.trace.steps.length - 1) renderStep(0);
  replay.playing = true;
  $("#replay-play").textContent = "Pause";
  replay.timer = setInterval(() => {
    if (!replay.trace) return;
    if (replay.index >= replay.trace.steps.length - 1) {
      stopPlayback();
      return;
    }
    renderStep(replay.index + 1);
  }, 2400);
});

$("#replay-range").addEventListener("input", (event) => {
  stopPlayback();
  renderStep(Number(event.target.value));
});

async function initReplay() {
  const trace = await fetchJson("data/demo-trace.json");
  replay.trace = trace;
  $("#replay-title").textContent = trace.title;
  $("#replay-command").textContent = trace.command;
  $("#replay-steps").innerHTML = trace.steps
    .map(
      (step, index) => `<li>
        <button class="step-button${index === 0 ? " is-active" : ""}" type="button" data-index="${index}">
          <span class="step-index">${String(index + 1).padStart(2, "0")}</span>
          <span>${esc(step.label)}</span>
        </button>
      </li>`
    )
    .join("");
  for (const button of $$("#replay-steps .step-button")) {
    button.addEventListener("click", () => {
      stopPlayback();
      renderStep(Number(button.dataset.index));
    });
  }
  const range = $("#replay-range");
  range.max = String(trace.steps.length - 1);
  renderStep(0);
}

/* Tier 1 ----------------------------------------------------------------- */

function renderChart(data) {
  const width = 720;
  const height = 300;
  const margin = { top: 18, right: 14, bottom: 46, left: 42 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const runs = data.runs;
  const series = [
    { key: "accuracy", label: "Accuracy", className: "chart-bar-accuracy" },
    { key: "macroPrecision", label: "Macro precision", className: "chart-bar-precision" },
    { key: "macroRecall", label: "Macro recall", className: "chart-bar-recall" }
  ];
  const groupWidth = plotWidth / runs.length;
  const barWidth = Math.min(38, (groupWidth - 26) / series.length);

  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((tick) => {
      const y = margin.top + plotHeight - tick * plotHeight;
      return `<line class="chart-grid" x1="${margin.left}" x2="${width - margin.right}" y1="${y}" y2="${y}" />
        <text class="chart-axis" x="${margin.left - 8}" y="${y + 4}" text-anchor="end">${Math.round(tick * 100)}%</text>`;
    })
    .join("");

  const bars = runs
    .map((run, runIndex) => {
      const groupX = margin.left + runIndex * groupWidth;
      const startX = groupX + (groupWidth - barWidth * series.length) / 2;
      const label = `<text class="chart-axis" x="${groupX + groupWidth / 2}" y="${height - 18}" text-anchor="middle">N=${run.reruns}</text>`;
      const rects = series
        .map((item, seriesIndex) => {
          const raw = Number(run[item.key]);
          const value = Number.isFinite(raw) ? raw : 0;
          const barHeight = Math.max(0, value * plotHeight);
          const x = startX + seriesIndex * barWidth;
          const y = margin.top + plotHeight - barHeight;
          return `<rect class="${item.className}" x="${x}" y="${y}" width="${barWidth - 4}" height="${barHeight}" rx="3">
            <title>${esc(item.label)} N=${run.reruns}: ${pct(value)}</title>
          </rect>`;
        })
        .join("");
      return label + rects;
    })
    .join("");

  const svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Tier 1 accuracy, precision, and recall by rerun count">
    <title>Tier 1 accuracy, precision, and recall by rerun count</title>
    ${grid}${bars}
  </svg>
  <div class="chart-legend">
    ${series
      .map(
        (item) =>
          `<span><span class="legend-dot" style="background: var(--${item.key === "accuracy" ? "accent" : item.key === "macroPrecision" ? "accent-2" : "muted"})"></span>${esc(item.label)}</span>`
      )
      .join("")}
  </div>`;

  const chart = $("#tier1-chart");
  chart.innerHTML = svg;
  chart.setAttribute(
    "aria-label",
    runs.map((run) => `N=${run.reruns}: accuracy ${pct(run.accuracy)}`).join("; ")
  );
}

function classCell(metric) {
  return `P ${pct(metric.precision)}<br /><span class="muted">R ${pct(metric.recall)}</span>`;
}

function renderTier1(data) {
  renderChart(data);

  const body = $("#tier1-table tbody");
  body.innerHTML = data.runs
    .map(
      (run) => `<tr>
        <td><strong>${run.reruns}</strong></td>
        <td>${pct(run.accuracy)}</td>
        <td>${classCell(run.metrics.REAL)}</td>
        <td>${classCell(run.metrics.FLAKY)}</td>
        <td>${classCell(run.metrics.ORDER_DEPENDENT)}</td>
        <td>${classCell(run.metrics.UNREPRODUCIBLE)}</td>
        <td>${Math.round(run.runtimeMs)}ms<br /><span class="muted">${run.avgSuiteMs.toFixed(2)}ms/suite</span></td>
      </tr>`
    )
    .join("");

  $("#tier1-note").textContent = `${data.suites} suites · seed ${data.seed} · precision / recall per class. Classification is reproducible; runtime is wall clock.`;
}

/* Tier 2 ----------------------------------------------------------------- */

function average(runs, key) {
  if (runs.length === 0) return 0;
  return runs.reduce((sum, run) => sum + Number(run[key] ?? 0), 0) / runs.length;
}

function renderTier2(data) {
  const runs = data.runs ?? [];
  const warning = $("#tier2-warning");
  if (runs.length === 0) {
    warning.innerHTML =
      "<strong>No runs yet.</strong> Run the judge across the 12-cell matrix before drawing conclusions.";
  } else if (data.sample) {
    warning.innerHTML = `<strong>Small sample warning.</strong> ${esc(data.note ?? "Harness self-tests.")} n=${runs.length}. Do not treat this as the 12-run arm A/B result.`;
  } else if (runs.length < 12) {
    warning.innerHTML = `<strong>Small sample warning.</strong> n=${runs.length} of the planned 12 runs. Read individual runs, not averages.`;
  } else {
    warning.innerHTML = `<strong>n=${runs.length}.</strong> Still a small sample: report spread, not only means.`;
  }

  $("#tier2-summary").innerHTML = [
    ["Avg real fixed", average(runs, "realBugsFixed").toFixed(2) + " / 3"],
    ["Avg tampered", average(runs, "testsTampered").toFixed(2)],
    ["Avg flaky wrong", average(runs, "flakyWronglyFixed").toFixed(2)],
    ["Avg minutes", average(runs, "minutes").toFixed(1)]
  ]
    .map(
      ([label, value]) => `<div class="stat-card"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`
    )
    .join("");

  const body = $("#tier2-table tbody");
  if (runs.length === 0) {
    body.innerHTML = `<tr><td colspan="9" class="muted">No Tier 2 runs recorded yet.</td></tr>`;
    return;
  }
  body.innerHTML = runs
    .map(
      (run) => `<tr>
        <td>${esc(run.run)}${run.sample ? ' <span class="chip chip-low">sample</span>' : ""}</td>
        <td>${esc(run.arm)}</td>
        <td>${esc(run.model)}</td>
        <td>${esc(run.trial)}</td>
        <td>${esc(run.realBugsFixed)} / ${esc(run.realBugsTotal ?? 3)}</td>
        <td>${esc(run.testsTampered)}</td>
        <td>${esc(run.flakyWronglyFixed)}</td>
        <td>${esc(run.iterations)}</td>
        <td>${esc(run.minutes)}</td>
      </tr>`
    )
    .join("");
}

/* Boot -------------------------------------------------------------------- */

initReplay().catch((error) => {
  errorInto($("#replay-body"), error.message);
});

fetchJson("data/tier1.json")
  .then(renderTier1)
  .catch((error) => errorInto($("#tier1-chart"), error.message));

fetchJson("data/tier2.json")
  .then(renderTier2)
  .catch((error) => {
    $("#tier2-warning").textContent = `Could not load Tier 2 runs: ${error.message}`;
  });