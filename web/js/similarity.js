import { D, isWales, displayName, fmt } from "./data.js";

const CFG = window.MSOA_CONFIG;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export const WEIGHTS = [
  { v: 0, label: "Off" }, { v: 0.5, label: "Low" }, { v: 1, label: "Medium" }, { v: 2, label: "High" }
];
export const weightLabel = (w) => (WEIGHTS.find((x) => x.v === w) || WEIGHTS[0]).label;

// ---- Criteria ----------------------------------------------------------------------
// A criterion is made of one or more components. Each component is a ratio of summed
// counts (num / den), optionally log10-transformed, standardised across all MSOAs.
// A criterion's weight is shared equally between its components.
function sumKeys(ds, keys) {
  const v = D.values[ds];
  return Array.from({ length: D.n }, (_, i) => {
    let a = 0;
    for (const k of keys) { if (v[k][i] == null) return null; a += v[k][i]; }
    return a;
  });
}
const minus = (a, b) => a.map((x, i) => (x == null || b[i] == null ? null : x - b[i]));
const plus = (...arrs) => arrs[0].map((_, i) => (arrs.some((a) => a[i] == null) ? null : arrs.reduce((s, a) => s + a[i], 0)));

export function buildCriteria() {
  const V = D.values;
  const developed = plus(minus(V.land.residential, V.land.x_gardens), V.land.industry_commerce, V.land.other_developed);
  const crit = [
    // Main criteria (on by default)
    { id: "developed", main: true, w: 2, coverage: "E", label: "Developed land",
      help: "Share of land in developed use vs non-developed (DLUHC definition; gardens count as non-developed).",
      comps: [{ label: "Developed land", num: developed, den: V.land.denom }] },
    { id: "residential", main: true, w: 1, coverage: "E", label: "Residential land",
      help: "Share of land used for homes, including their gardens.",
      comps: [{ label: "Residential land", num: V.land.residential, den: V.land.denom }] },
    { id: "commercial", main: true, w: 1, coverage: "E", label: "Commercial and industrial land",
      help: "Share of land used for offices, retail, industry, and storage and warehousing.",
      comps: [{ label: "Commercial and industrial land", num: V.land.industry_commerce, den: V.land.denom }] },
    { id: "settlement", main: true, w: 2, label: "Settlement type (urban / rural)",
      help: "Mix of residents living in urban, larger rural and smaller rural areas (RUC 2021). Mixed selections are matched on their mix.",
      comps: [{ label: "Residents in urban areas", num: sumKeys("ruc", ["UN1", "UF1"]), den: V.ruc.denom },
              { label: "Residents in smaller rural areas", num: sumKeys("ruc", ["RSN1", "RSF1"]), den: V.ruc.denom }] },
    { id: "remote", main: true, w: 1, label: "Distance from a major town or city",
      help: "Share of residents in areas classed as further from a major town or city (RUC 2021).",
      comps: [{ label: "Residents further from a major town or city", num: sumKeys("ruc", ["UF1", "RLF1", "RSF1"]), den: V.ruc.denom }] },
    // Other criteria (off by default)
    { id: "density", w: 0, label: "Population density",
      comps: [{ label: "Population density", note: "people per km²", num: V.density.num, den: V.density.den, log: true, kind: "rate", mult: 1, dp: 0 }] },
    { id: "conn", w: 0, label: "Transport connectivity",
      help: "DfT connectivity score (0–100) by walking, cycling and public transport (excludes car), population-weighted.",
      comps: [{ label: "Transport connectivity (overall)", note: "score 0–100", num: V.conn.overall, den: V.conn.denom, kind: "score", mult: 1 }] },
    { id: "gvajob", w: 0, label: "GVA per job",
      help: "Gross value added per job at workplaces in the area (ONS small area GVA and BRES, 2023). Compared on a log scale.",
      comps: [{ label: "GVA per job", note: "£", num: V.gva.gva_m, den: V.gva.jobs, log: true, kind: "rate", mult: 1e6, prefix: "£", dp: 0 }] },
    { id: "young", w: 0, label: "Aged 0 to 14", comps: [{ label: "Aged 0 to 14", num: V.age.a0_14, den: V.age.denom }] },
    { id: "old", w: 0, label: "Aged 65 and over", comps: [{ label: "Aged 65 and over", num: V.age.a65p, den: V.age.denom }] },
    { id: "abroad", w: 0, label: "Born outside the UK", comps: [{ label: "Born outside the UK", num: minus(V.cob.denom, V.cob.uk), den: V.cob.denom }] },
    { id: "employed", w: 0, label: "In employment (16+)", comps: [{ label: "In employment (16+)", num: V.eco.employed, den: V.eco.denom }] },
    { id: "l4p", w: 0, label: "Level 4+ qualifications (16+)", comps: [{ label: "Level 4+ qualifications", num: V.qual.l4p, den: V.qual.denom }] },
    { id: "dep2", w: 0, label: "Households deprived in 2+ dimensions", comps: [{ label: "Households deprived in 2+ dimensions", num: sumKeys("dep", ["d2", "d3p"]), den: V.dep.denom }] },
    { id: "agri", w: 0, coverage: "E", label: "Agricultural land", comps: [{ label: "Agricultural land", num: V.land.agriculture, den: V.land.denom }] },
    { id: "green", w: 0, coverage: "E", label: "Forest, open land and water", comps: [{ label: "Forest, open land and water", num: V.land.forest_open_water, den: V.land.denom }] }
  ];
  crit.forEach((c) => { c.coverage = c.coverage || "EW"; c.comps = c.comps.map(withStats); });
  return crit;
}

function withStats(f) {
  const vals = [];
  for (let i = 0; i < D.n; i++) {
    if (f.num[i] == null || f.den[i] == null || !f.den[i]) continue;
    vals.push(transform(f, f.num[i] / f.den[i]));
  }
  const mu = vals.reduce((a, b) => a + b, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mu) ** 2, 0) / vals.length) || 1;
  return { ...f, mu, sd };
}
const transform = (f, v) => (f.log ? Math.log10(Math.max(v, 1e-6)) : v);

// Group value of a component (display units: % or people per km²) and its z-score
export function compValue(f, idx) {
  let a = 0, b = 0;
  for (const i of idx) { if (f.num[i] == null || f.den[i] == null) return null; a += f.num[i]; b += f.den[i]; }
  if (!b) return null;
  const r = a / b;
  return { display: (f.mult ?? 100) * r, z: (transform(f, r) - f.mu) / f.sd };
}
// Components format like metrics (kind defaults to share = %)
export function fmtComp(f, v) {
  return fmt({ kind: f.kind || "share", prefix: f.prefix, dp: f.dp }, v);
}
// Gap between two groups on one criterion, in SD units (RMS over components)
export function critGap(c, a, b) {
  let s = 0;
  for (const f of c.comps) {
    const va = compValue(f, a), vb = compValue(f, b);
    if (!va || !vb) return null;
    s += (va.z - vb.z) ** 2;
  }
  return Math.sqrt(s / c.comps.length);
}

// ---- UI ------------------------------------------------------------------------------
function rowHTML(c) {
  return `<div class="feat-row">
      <label for="w-${c.id}" title="${esc(c.help || "")}">${esc(c.label)}</label>
      <select id="w-${c.id}" data-crit="${c.id}">
        ${WEIGHTS.map((w) => `<option value="${w.v}" ${w.v === c.w ? "selected" : ""}>${w.label}</option>`).join("")}
      </select>
      ${c.help ? `<div class="note">${esc(c.help)}${c.coverage === "E" ? " England only." : ""}</div>`
               : c.coverage === "E" ? `<div class="note">England only.</div>` : ""}
    </div>`;
}
export function renderCriteriaControls(crit) {
  document.getElementById("sim-features").innerHTML = crit.filter((c) => c.main).map(rowHTML).join("");
  document.getElementById("sim-other").innerHTML = crit.filter((c) => !c.main).map(rowHTML).join("");
  document.querySelectorAll("#sim-settings select[data-crit]").forEach((s) => s.addEventListener("change", () => {
    crit.find((c) => c.id === s.dataset.crit).w = +s.value;
  }));
}

// "Clearly higher / lower" GVA per job: a fixed factor either way, on group totals
// (Σ GVA / Σ jobs). 1.25 = at least 25% higher, or at least 20% lower (1/1.25 = 0.8).
// About 0.7 SD of log GVA per job across MSOAs, so well beyond small-area noise.
export const GVA_FACTOR = 1.25;
export const gvaPerJob = (idx) => {
  let a = 0, b = 0;
  for (const i of idx) { const g = D.values.gva.gva_m[i], j = D.values.gva.jobs[i]; if (g == null || j == null) return null; a += g; b += j; }
  return b > 0 ? (a * 1e6) / b : null;
};
export const GVA_DIR_TEXT = { 1: `at least ${Math.round((GVA_FACTOR - 1) * 100)}% higher`,
                      "-1": `at least ${Math.round((1 - 1 / GVA_FACTOR) * 100)}% lower` };

let worker;
export function runSimilarity(crit, selIdx) {
  const k = selIdx.length;
  let active = crit.filter((c) => c.w > 0);
  const notes = [];
  const gvaDir = +document.getElementById("opt-gva").value;
  const gvaSel = gvaDir ? gvaPerJob(selIdx) : null;
  if (gvaDir && gvaSel == null) return Promise.reject(new Error("GVA per job isn't available for your selection, so the GVA option can't be used."));
  if (gvaDir && active.some((c) => c.id === "gvajob")) {
    active = active.filter((c) => c.id !== "gvajob");
    notes.push("The GVA per job criterion was ignored because you asked for groups with clearly different GVA per job.");
  }
  if (active.some((c) => c.coverage === "E") && selIdx.some(isWales)) {
    active = active.filter((c) => c.coverage !== "E");
    notes.push("Land use criteria were skipped because your selection includes Welsh areas (land use covers England only).");
  }
  if (!active.length) return Promise.reject(new Error("Turn on at least one similarity criterion."));
  const useLand = active.some((c) => c.coverage === "E");
  if (useLand) notes.push("Land use covers England only, so Welsh areas weren't considered.");

  // Flatten to components; a criterion's weight is split across its components
  const comps = active.flatMap((c) => c.comps.map((f) => ({ ...f, w: c.w / c.comps.length })));

  const eligible = new Uint8Array(D.n).fill(1);
  for (const i of selIdx) { eligible[i] = 0; for (const nb of D.adj[i]) eligible[nb] = 0; }
  const sameLad = document.getElementById("opt-same-lad").checked;
  const popOpt = document.getElementById("opt-pop").checked;
  const ladSet = new Set(selIdx.map((i) => D.msoa.lad[i]));
  for (let i = 0; i < D.n; i++) {
    if (!eligible[i]) continue;
    if (sameLad && ladSet.has(D.msoa.lad[i])) { eligible[i] = 0; continue; }
    for (const f of comps) if (f.num[i] == null || f.den[i] == null || !f.den[i]) { eligible[i] = 0; break; }
    if (gvaDir && (D.values.gva.gva_m[i] == null || D.values.gva.jobs[i] == null)) eligible[i] = 0;
  }
  // Group-level condition, applied in the worker before the best groups are picked
  const gva = gvaDir ? {
    num: D.values.gva.gva_m.map((x) => (x ?? 0) * 1e6), den: D.values.gva.jobs.map((x) => x ?? 0),
    min: gvaDir > 0 ? gvaSel * GVA_FACTOR : 0, max: gvaDir < 0 ? gvaSel / GVA_FACTOR : Infinity
  } : null;

  const payload = {
    n: D.n, adj: D.adj, k,
    feats: comps.map((f) => ({ num: f.num.map((x) => x ?? 0), den: f.den.map((x) => x ?? 0), log: !!f.log, mu: f.mu, sd: f.sd, w: f.w })),
    target: selIdx, eligible,
    x: D.msoa.x, y: D.msoa.y, area: D.values.density.den, pop: D.values.density.num,
    popTol: popOpt ? 0.25 : 0, gva,
    nGroups: CFG.N_SIMILAR_GROUPS, lambda: 0.3
  };
  if (!worker) worker = new Worker("js/similarity.worker.js");
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => {
      const res = { ...e.data, active: active.map((c) => ({ ...c })), notes, options: { sameLad, popOpt, gvaDir }, k, gvaSel };
      res.groups.forEach((g) => { g.gvaJob = gvaPerJob(g.members); });
      if (gvaDir) {
        const want = CFG.N_SIMILAR_GROUPS, cond = `GVA per job ${GVA_DIR_TEXT[gvaDir]} than your selection's ${fmtGva(gvaSel)}`;
        res.gvaFlag = res.groups.length < want
          ? (res.groups.length
            ? (res.groups.length === 1
              ? `Only 1 group (of the ${want} sought) has ${cond}. Showing that group only.`
              : `Only ${res.groups.length} groups (of the ${want} sought) have ${cond}. Showing those only.`)
            : `No groups have ${cond}.`)
          : "";
        res.gvaCond = cond;
      }
      resolve(res);
    };
    worker.onerror = (e) => reject(e);
    worker.postMessage(payload);
  });
}

const fmtGva = (v) => fmt({ kind: "rate", prefix: "£", dp: 0 }, v);

export function groupTitle(members) {
  return [...new Set(members.map((i) => D.msoa.ladnm[i]))].join(", ");
}

export function methodHTML(res) {
  const crit = res.active.map((c) => `${esc(c.label)} (${weightLabel(c.w).toLowerCase()})`).join(", ");
  return `<p><b>How these were chosen:</b> groups of ${res.k} neighbouring MSOAs whose combined profile is closest to your selection's on ${crit}. <b>Distance</b> is the average gap across these criteria in standard deviations (0 = identical; below about 0.3 is a close match).</p>
    ${res.gvaCond ? `<p>Only groups with ${esc(res.gvaCond)} were kept. GVA per job is the group's total GVA divided by its total jobs (2023).</p>` : ""}
    ${res.notes.length ? `<p class="warn">${res.notes.map(esc).join(" ")}</p>` : ""}
    <details><summary>More on the method, and why 5 groups</summary>
      <p>Your ${res.k} areas are combined into one profile by adding up their residents and land (not by averaging percentages). Each criterion is scored relative to all MSOAs, so criteria on different scales can be compared and weighted.</p>
      <p>Starting from every eligible MSOA in turn, the tool grows a group of ${res.k} neighbouring MSOAs, each time adding the neighbour that keeps the group's combined profile closest to yours, with a small penalty for straggly shapes. ${res.candidates.toLocaleString("en-GB")} candidate groups were compared and ranked by distance.</p>
      <p><b>Why 5?</b> The 5 best groups that don't overlap each other or touch your selection give a range of comparators while keeping the map, data card and report readable. Matches further down the list are progressively less similar.</p>
    </details>`;
}

export function renderResults(res, colours, pinned, { onTogglePin, onZoom }) {
  const list = document.getElementById("sim-results");
  const gvaLine = (g) => {
    if (!res.gvaSel || g.gvaJob == null) return "";
    const pct = Math.round((g.gvaJob / res.gvaSel - 1) * 100);
    return ` · GVA per job ${fmtGva(g.gvaJob)} (${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)}%)`;
  };
  list.innerHTML = res.groups.map((g, gi) => `
    <li data-g="${gi}" class="${pinned.has(gi) ? "pinned" : ""}" title="Show this group in the data card">
      <span class="badge" style="background:${colours[gi]}">${gi + 1}</span>
      <div class="g-text">
        <div class="g-title">${esc(groupTitle(g.members))}</div>
        <div class="g-members">${g.members.map((i) => esc(displayName(i))).join(" · ")}</div>
        <div class="muted">Distance ${g.d.toFixed(2)} · ${Math.round(g.pop).toLocaleString("en-GB")} residents${gvaLine(g)}</div>
      </div>
      <button class="zoom-btn" data-zoom="${gi}" aria-label="Zoom to group ${gi + 1}" title="Zoom to group">⌖</button>
    </li>`).join("");
  list.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => onTogglePin(+li.dataset.g)));
  list.querySelectorAll("[data-zoom]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); onZoom(+b.dataset.zoom); }));
}
