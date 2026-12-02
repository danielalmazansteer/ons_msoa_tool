import { D, loadData, metricsOf, fmt, groupBBox, coverageNote } from "./data.js";
import { initMap, colourBy, showSelection, showGroups, fitTo, getMap, GROUP_COLOURS } from "./map.js";
import { renderDataCard } from "./datacard.js";
import * as S from "./selection.js";
import { buildCriteria, renderCriteriaControls, runSimilarity, renderResults, methodHTML } from "./similarity.js";
import { openReport, closeReport, downloadCSV, rerender, isOpen, showTab } from "./report.js";

const CFG = window.MSOA_CONFIG;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const SEL_COLOUR = () => getComputedStyle(document.documentElement).getPropertyValue("--sel").trim() || "#0b0b0b";

const state = { ds: null, metric: null, groups: [], sim: null, crit: null, hovered: null, pinned: new Set() };

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

// ---- Theme --------------------------------------------------------------------------------
function currentTheme() {
  const t = document.documentElement.dataset.theme;
  if (t === "light" || t === "dark") return t;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
function syncThemeButton() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  $("theme-label").textContent = next === "dark" ? "Dark" : "Light";
  $("theme-btn").setAttribute("aria-label", `Switch to ${next} mode`);
}
function toggleTheme() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("msoa-theme", next); } catch (e) { /* storage unavailable */ }
  syncThemeButton();
  updateDataCard();
  if (isOpen()) rerender();
}

async function start() {
  syncThemeButton();
  $("theme-btn").addEventListener("click", toggleTheme);
  try {
    await loadData();
  } catch (e) {
    $("loading").textContent = `Could not load data: ${e.message}. Serve the web/ folder over http (see README).`;
    return;
  }
  state.ds = D.dsById.cob;   // default map: country of birth, born elsewhere in Europe
  state.metric = metricsOf(state.ds).find((m) => m.key === "europe");
  state.crit = buildCriteria();
  renderCriteriaControls(state.crit);
  populateSelectors();
  $("attrib").innerHTML = D.meta.attribution.map(esc).join("<br>");

  initMap({
    onStyleReady: () => { $("loading").hidden = true; applyMetric(); refreshSelection(); showGroups(state.groups, togglePin); },
    onHover: (i) => { if (state.hovered !== i) { state.hovered = i; updateDataCard(); } },
    onClick: (i) => {
      const r = S.toggle(i);
      if (!r.ok) { toast(r.message); return; }
      selectionChanged();
    },
    onToast: toast
  });
  // Handle for debugging / testing in the console
  window.msoaApp = { D, state, sel: S.sel, getMap,
    toggleArea: (i) => { const r = S.toggle(i); if (r.ok) selectionChanged(); else toast(r.message); return r; },
    hover: (i) => { state.hovered = i; updateDataCard(); } };

  $("legend-toggle").addEventListener("click", () => {
    const c = $("legend-card").classList.toggle("collapsed");
    $("legend-toggle").setAttribute("aria-expanded", String(!c));
  });
  $("sel-clear").addEventListener("click", () => { S.clear(); selectionChanged(); });
  $("sim-run").addEventListener("click", findSimilar);
  $("report-btn").addEventListener("click", () => openReport(reportGroups(), state.sim));
  $("report-close").addEventListener("click", closeReport);
  $("report-csv").addEventListener("click", downloadCSV);
  $("tab-areas").addEventListener("click", () => showTab("areas"));
  $("tab-metrics").addEventListener("click", () => showTab("metrics"));
  $("report").addEventListener("click", (e) => { if (e.target.id === "report") closeReport(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && isOpen()) closeReport(); });
  let rt; window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(rerender, 150); });
  updateButtons();
}

// ---- Dataset / metric selectors ----------------------------------------------------
function populateSelectors() {
  $("ds-select").innerHTML = D.datasets.map((d) =>
    `<option value="${d.id}">${esc(d.label)}${d.coverage === "E" ? " (England only)" : ""}</option>`).join("");
  $("ds-select").value = state.ds.id;
  fillCats();
  $("ds-select").addEventListener("change", () => {
    state.ds = D.dsById[$("ds-select").value];
    const ms = metricsOf(state.ds);
    state.metric = ms.find((m) => m.key === state.ds.default) || ms[0];
    fillCats();
    applyMetric();
  });
  $("cat-select").addEventListener("change", () => {
    state.metric = metricsOf(state.ds).find((m) => m.id === $("cat-select").value);
    applyMetric();
  });
}
function fillCats() {
  const ms = metricsOf(state.ds);
  $("cat-wrap").hidden = state.ds.type === "ratio" || state.ds.type === "class";
  $("cat-select").innerHTML = ms.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join("");
  $("cat-select").value = state.metric.id;
}

function applyMetric() {
  const lg = colourBy(state.metric, state.ds);
  if (!lg) return;
  const ds = state.ds, m = state.metric;
  $("legend-title").textContent = ds.type === "class" || ds.type === "ratio" ? ds.label : m.label;
  $("legend-sub").textContent = ds.type === "class" ? ""
    : m.kind === "share" ? `% of ${ds.universe.toLowerCase()}`
    : m.kind === "score" ? "Score 0–100 (100 = best-connected place)" : m.unit;
  let html = "";
  if (lg.type === "class") {
    html = lg.items.map((it) => `<div class="legend-row"><span class="legend-swatch" style="background:${it.colour}"></span>${esc(it.label)}</div>`).join("");
  } else {
    const b = lg.breaks;
    html = lg.colours.map((c, k) =>
      `<div class="legend-row"><span class="legend-swatch" style="background:${c}"></span>${fmt(m, b[k])} to ${fmt(m, b[k + 1])}</div>`).join("");
    if (lg.missing) html += `<div class="legend-row"><span class="legend-swatch" style="background:#cfcdc6"></span>No data${ds.coverage === "E" ? " (Wales)" : ""}</div>`;
  }
  $("legend").innerHTML = html;
  $("legend-note").textContent = [lg.type === "seq" ? "Quintiles: five equal-sized groups of MSOAs." : "",
    coverageNote(ds) ? coverageNote(ds) + "." : "", `Source: ${ds.source}.`].filter(Boolean).join(" ");
  updateDataCard();
  if (isOpen()) rerender();
}

// ---- Data card -----------------------------------------------------------------------------
function updateDataCard() {
  if (!state.ds) return;
  const series = [];
  if (S.sel.idx.length) series.push({ label: S.sel.idx.length > 1 ? "Your selection" : "Selected area", colour: SEL_COLOUR(), idx: [...S.sel.idx] });
  [...state.pinned].sort((a, b) => a - b).forEach((gi) => {
    const g = state.groups[gi];
    if (g) series.push({ label: g.name, colour: g.colour, idx: g.members });
  });
  renderDataCard({ ds: state.ds, metric: state.metric, hovered: state.hovered, series });
}

// ---- Selection -------------------------------------------------------------------------
function selectionChanged() {
  // Any change to the selection invalidates previous similar groups
  state.groups = []; state.sim = null; state.pinned.clear();
  showGroups([], togglePin);
  $("sim-results").innerHTML = "";
  $("sim-status").textContent = ""; $("sim-status").classList.remove("warn");
  $("sim-method").hidden = true;
  $("sim-pin-help").hidden = true;
  refreshSelection();
}
function refreshSelection() {
  showSelection(S.sel.idx);
  S.renderSelection(state, {
    onRemove: (i) => { S.remove(i); selectionChanged(); },
    onZoom: (b) => fitTo(b, 13)
  });
  updateButtons();
  updateDataCard();
}
function updateButtons() {
  const n = S.sel.idx.length;
  const okSim = n >= CFG.MIN_SIMILARITY_SELECTION && S.contiguous();
  $("sim-run").disabled = !okSim;
  $("sim-help").hidden = okSim;
  $("report-btn").disabled = n === 0;
  $("report-btn").title = n ? "Compare your selection (and any similar groups) across metrics" : "Select an area first";
}

// ---- Similarity -------------------------------------------------------------------------
async function findSimilar() {
  const idx = [...S.sel.idx];
  $("sim-run").disabled = true;
  $("sim-status").textContent = "Searching…"; $("sim-status").classList.remove("warn"); $("sim-status").classList.add("muted");
  try {
    const res = await runSimilarity(state.crit, idx);
    state.sim = res;
    state.pinned.clear();
    state.groups = res.groups.map((g, gi) => ({ ...g, name: `Group ${gi + 1}`, colour: GROUP_COLOURS[gi] }));
    showGroups(state.groups, togglePin);
    renderGroupList();
    $("sim-status").textContent = res.gvaFlag
      ? `${res.gvaFlag}${state.groups.length ? "" : " Try fewer criteria or turn off the options above."}`
      : state.groups.length
        ? `Found ${state.groups.length} groups of ${idx.length} neighbouring MSOAs${res.gvaCond ? ` with ${res.gvaCond}` : ""}.`
        : "No matching groups found. Try fewer criteria or turn off the options above.";
    $("sim-status").classList.toggle("warn", !!res.gvaFlag);
    $("sim-status").classList.toggle("muted", !res.gvaFlag);
    $("sim-method").innerHTML = methodHTML(res);
    $("sim-method").hidden = !state.groups.length;
    $("sim-pin-help").hidden = !state.groups.length;
    if (state.groups.length) fitTo(groupBBox([...idx, ...state.groups.flatMap((g) => g.members)]), 11);
    updateDataCard();
  } catch (e) {
    $("sim-status").textContent = e.message || "Search failed.";
  } finally {
    updateButtons();
  }
}
function renderGroupList() {
  renderResults({ groups: state.groups, gvaSel: state.sim?.gvaSel }, GROUP_COLOURS, state.pinned, { onTogglePin: togglePin, onZoom: zoomGroup });
}
const MAX_PINNED = 4;   // keeps the data card within the map without scrolling
function togglePin(gi) {
  if (state.pinned.has(gi)) state.pinned.delete(gi);
  else if (state.pinned.size >= MAX_PINNED) { toast(`The data card shows up to ${MAX_PINNED} groups at once. Click a pinned group to remove it first.`); return; }
  else state.pinned.add(gi);
  renderGroupList();
  updateDataCard();
}
function zoomGroup(gi) {
  const g = state.groups[gi];
  if (g) fitTo(groupBBox(g.members), 13);
}

function reportGroups() {
  return [
    { name: "Your selection", colour: SEL_COLOUR(), members: [...S.sel.idx], isSel: true },
    ...state.groups.map((g) => ({ name: g.name, colour: g.colour, members: g.members, d: g.d, pop: g.pop }))
  ];
}

start();
