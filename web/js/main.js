import { D, loadData, metricsOf, fmt, groupBBox, coverageNote } from "./data.js";
import { initMap, colourBy, showSelection, showGroups, fitTo, getMap, GROUP_COLOURS } from "./map.js";
import { updateHoverCard, moveHoverCard } from "./hovercard.js";
import * as S from "./selection.js";
import { buildFeatures, renderFeatureControls, runSimilarity, renderResults } from "./similarity.js";
import { openReport, closeReport, downloadCSV, rerender, isOpen } from "./report.js";

const CFG = window.MSOA_CONFIG;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const state = { ds: null, metric: null, groups: [], feats: null, lastEvent: null };

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

async function start() {
  try {
    await loadData();
  } catch (e) {
    $("loading").textContent = `Could not load data: ${e.message}. Serve the web/ folder over http (see README).`;
    return;
  }
  state.ds = D.dsById.cob;
  state.metric = metricsOf(state.ds).find((m) => m.key === state.ds.default);
  state.feats = buildFeatures();
  renderFeatureControls(state.feats);
  populateSelectors();
  $("attrib").innerHTML = D.meta.attribution.map(esc).join("<br>");

  initMap({
    onStyleReady: () => { $("loading").hidden = true; applyMetric(); refreshSelection(); showGroups(state.groups, zoomGroup); },
    onHover: (i, ev) => { updateHoverCard(i, ev, state); },
    onClick: (i) => {
      const r = S.toggle(i);
      if (!r.ok) { toast(r.message); return; }
      selectionChanged();
    },
    onToast: toast
  });
  document.addEventListener("mousemove", (e) => moveHoverCard(e));
  $("map").addEventListener("mouseleave", () => updateHoverCard(null));
  window.msoaApp = { D, state, sel: S.sel, getMap };   // handle for debugging in the console

  $("sel-clear").addEventListener("click", () => { S.clear(); selectionChanged(); });
  $("sim-run").addEventListener("click", findSimilar);
  $("report-btn").addEventListener("click", () => openReport(reportGroups()));
  $("report-close").addEventListener("click", closeReport);
  $("report-csv").addEventListener("click", downloadCSV);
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
    refreshSelection();
  });
  $("cat-select").addEventListener("change", () => {
    state.metric = metricsOf(state.ds).find((m) => m.id === $("cat-select").value);
    applyMetric();
    refreshSelection();
  });
}
function fillCats() {
  const ms = metricsOf(state.ds);
  const hide = state.ds.type === "ratio" || state.ds.type === "class";
  $("cat-wrap").hidden = hide;
  $("cat-select").innerHTML = ms.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join("");
  $("cat-select").value = state.metric.id;
  document.querySelector(".hc-foot").lastChild.textContent =
    state.ds.coverage === "E" ? " England average" : " England and Wales average";
}

function applyMetric() {
  const lg = colourBy(state.metric, state.ds);
  if (!lg) return;
  const ds = state.ds, m = state.metric;
  $("legend-title").textContent = ds.type === "class" ? ds.label : ds.type === "ratio" ? ds.label : `${m.label}`;
  $("legend-sub").textContent = ds.type === "ratio" ? m.unit : ds.type === "class" ? ds.source : `% of ${ds.universe.toLowerCase()}`;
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
  $("legend-note").textContent = [lg.type === "seq" ? "Five equal-sized groups of MSOAs (quintiles)." : "",
    coverageNote(ds) ? coverageNote(ds) + "." : "", `Source: ${ds.source}.`]
    .filter(Boolean).join(" ");
  if (isOpen()) rerender();
}

// ---- Selection -------------------------------------------------------------------------
function selectionChanged() {
  // Any change to the selection invalidates previous similar groups
  state.groups = [];
  showGroups([], zoomGroup);
  $("sim-results").innerHTML = "";
  $("sim-status").textContent = "";
  refreshSelection();
}
function refreshSelection() {
  showSelection(S.sel.idx);
  S.renderSelection(state, {
    onRemove: (i) => { S.remove(i); selectionChanged(); },
    onZoom: (b) => fitTo(b, 13)
  });
  updateButtons();
}
function updateButtons() {
  const n = S.sel.idx.length;
  const okSim = n >= CFG.MIN_SIMILARITY_SELECTION && S.contiguous();
  $("sim-run").disabled = !okSim;
  $("sim-help").hidden = okSim;
  $("report-btn").disabled = n === 0;
  $("report-btn").title = n ? "Compare the selection (and similar groups) across metrics" : "Select an area first";
}

// ---- Similarity -------------------------------------------------------------------------
async function findSimilar() {
  const idx = [...S.sel.idx];
  $("sim-run").disabled = true;
  $("sim-status").textContent = "Searching…";
  try {
    const res = await runSimilarity(state.feats, idx);
    state.groups = res.groups.map((g, gi) => ({ ...g, name: `Group ${gi + 1}`, colour: GROUP_COLOURS[gi] }));
    showGroups(state.groups, zoomGroup);
    renderResults(res, GROUP_COLOURS, { onSelect: zoomGroup });
    const crit = res.active.map((f) => f.label.replace(/ \(.*\)/, "")).join(", ");
    $("sim-status").innerHTML = state.groups.length
      ? `${state.groups.length} groups of ${idx.length} neighbouring MSOAs, matched on: ${esc(crit)}. Lower distance = closer match (SD units).` +
        (res.notes.length ? `<br>${res.notes.map(esc).join("<br>")}` : "")
      : `No matching groups found. Try relaxing the options.`;
    if (state.groups.length) {
      fitTo(groupBBox([...idx, ...state.groups.flatMap((g) => g.members)]), 11);
    }
  } catch (e) {
    $("sim-status").textContent = e.message || "Search failed.";
  } finally {
    updateButtons();
  }
}
function zoomGroup(gi) {
  const g = state.groups[gi];
  if (g) fitTo(groupBBox(g.members), 13);
}

function reportGroups() {
  return [
    { name: "Your selection", colour: "#0b0b0b", members: [...S.sel.idx], isSel: true },
    ...state.groups.map((g) => ({ name: g.name, colour: g.colour, members: g.members }))
  ];
}

start();
