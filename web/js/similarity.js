import { D, isWales, displayName } from "./data.js";

const CFG = window.MSOA_CONFIG;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const WEIGHTS = [
  { v: 0, label: "Off" }, { v: 0.5, label: "Low" }, { v: 1, label: "Medium" }, { v: 2, label: "High" }
];

// Similarity features: ratios of summed counts. coverage "E" = England only.
function sumKeys(ds, keys) {
  const v = D.values[ds];
  return Array.from({ length: D.n }, (_, i) => keys.reduce((a, k) => (v[k][i] == null ? null : a == null ? null : a + v[k][i]), 0));
}
export function buildFeatures() {
  const V = D.values;
  const minus = (a, b) => a.map((x, i) => (x == null || b[i] == null ? null : x - b[i]));
  return [
    { id: "density", label: "Population density (log)", num: V.density.num, den: V.density.den, log: true, w: 2 },
    { id: "urban", label: "Share living in urban areas (RUC 2021)", num: sumKeys("ruc", ["UN1", "UF1"]), den: V.ruc.denom, w: 2 },
    { id: "young", label: "Aged 0 to 14", num: V.age.a0_14, den: V.age.denom, w: 1 },
    { id: "old", label: "Aged 65 and over", num: V.age.a65p, den: V.age.denom, w: 1 },
    { id: "abroad", label: "Born outside the UK", num: minus(V.cob.denom, V.cob.uk), den: V.cob.denom, w: 1 },
    { id: "employed", label: "In employment (16+)", num: V.eco.employed, den: V.eco.denom, w: 1 },
    { id: "l4p", label: "Level 4+ qualifications (16+)", num: V.qual.l4p, den: V.qual.denom, w: 1 },
    { id: "dep2", label: "Households deprived in 2+ dimensions", num: sumKeys("dep", ["d2", "d3p"]), den: V.dep.denom, w: 1 },
    { id: "developed", label: "Developed land (land use)", num: sumKeys("land", ["residential", "other_developed"]), den: V.land.denom, w: 2, coverage: "E" },
    { id: "agri", label: "Agricultural land (land use)", num: V.land.agriculture, den: V.land.denom, w: 1, coverage: "E" },
    { id: "green", label: "Forest, open land and water (land use)", num: V.land.forest_open_water, den: V.land.denom, w: 0, coverage: "E" }
  ].map(withStats);
}

function withStats(f) {
  const vals = [];
  for (let i = 0; i < D.n; i++) {
    if (f.num[i] == null || f.den[i] == null || !f.den[i]) continue;
    let v = f.num[i] / f.den[i];
    if (f.log) v = Math.log10(Math.max(v, 1e-6));
    vals.push(v);
  }
  const mu = vals.reduce((a, b) => a + b, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mu) ** 2, 0) / vals.length) || 1;
  return { ...f, mu, sd, coverage: f.coverage || "EW" };
}

export function renderFeatureControls(feats) {
  const box = document.getElementById("sim-features");
  box.innerHTML = feats.map((f) => `
    <div class="feat-row">
      <label for="w-${f.id}">${esc(f.label)}</label>
      <select id="w-${f.id}" data-feat="${f.id}">
        ${WEIGHTS.map((w) => `<option value="${w.v}" ${w.v === f.w ? "selected" : ""}>${w.label}</option>`).join("")}
      </select>
      ${f.coverage === "E" ? `<div class="note">England only: when on, Welsh areas are excluded from results.</div>` : ""}
    </div>`).join("");
  box.querySelectorAll("select").forEach((s) => s.addEventListener("change", () => {
    feats.find((f) => f.id === s.dataset.feat).w = +s.value;
  }));
}

let worker;
export function runSimilarity(feats, selIdx) {
  const k = selIdx.length;
  const anyWelshSel = selIdx.some(isWales);
  let active = feats.filter((f) => f.w > 0);
  const notes = [];
  const landOn = active.some((f) => f.coverage === "E");
  if (landOn && anyWelshSel) {
    active = active.filter((f) => f.coverage !== "E");
    notes.push("Land use features were skipped because your selection includes Welsh areas (land use covers England only).");
  }
  if (!active.length) return Promise.reject(new Error("Turn on at least one similarity criterion."));
  const useLand = active.some((f) => f.coverage === "E");

  // Eligibility: not selected, not bordering the selection, covered for all active features, options
  const eligible = new Uint8Array(D.n).fill(1);
  const selSet = new Set(selIdx);
  for (const i of selIdx) { eligible[i] = 0; for (const nb of D.adj[i]) eligible[nb] = 0; }
  const sameLad = document.getElementById("opt-same-lad").checked;
  const ladSet = new Set(selIdx.map((i) => D.msoa.lad[i]));
  for (let i = 0; i < D.n; i++) {
    if (!eligible[i]) continue;
    if (sameLad && ladSet.has(D.msoa.lad[i])) { eligible[i] = 0; continue; }
    for (const f of active) if (f.num[i] == null || f.den[i] == null || !f.den[i]) { eligible[i] = 0; break; }
  }
  if (useLand) notes.push("Land use is England-only, so Welsh areas weren't considered.");

  const payload = {
    n: D.n, adj: D.adj, k,
    feats: active.map((f) => ({ id: f.id, num: f.num.map((x) => x ?? 0), den: f.den.map((x) => x ?? 0), log: !!f.log, mu: f.mu, sd: f.sd, w: f.w })),
    target: selIdx, eligible,
    x: D.msoa.x, y: D.msoa.y, area: D.values.density.den, pop: D.values.density.num,
    popTol: document.getElementById("opt-pop").checked ? 0.25 : 0,
    nGroups: CFG.N_SIMILAR_GROUPS, lambda: 0.3
  };
  if (!worker) worker = new Worker("js/similarity.worker.js");
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => resolve({ ...e.data, active, notes, selSet });
    worker.onerror = (e) => reject(e);
    worker.postMessage(payload);
  });
}

export function groupTitle(members) {
  const lads = [...new Set(members.map((i) => D.msoa.ladnm[i]))];
  return lads.join(", ");
}

export function renderResults(res, colours, { onSelect }) {
  const list = document.getElementById("sim-results");
  list.innerHTML = res.groups.map((g, gi) => `
    <li data-g="${gi}" title="Zoom to group ${gi + 1}">
      <span class="badge" style="background:${colours[gi]}">${gi + 1}</span>
      <div class="g-text">
        <div class="g-title">${esc(groupTitle(g.members))}</div>
        <div class="g-members">${g.members.map((i) => esc(displayName(i))).join(" · ")}</div>
        <div class="muted">Profile distance ${g.d.toFixed(2)} · population ${Math.round(g.pop).toLocaleString("en-GB")}</div>
      </div>
    </li>`).join("");
  list.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => onSelect(+li.dataset.g)));
}
