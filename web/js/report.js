import { D, allMetrics, metricsOf, msoaValue, groupValue, ewStats, fmt, fmtTick, displayName, coverageNote } from "./data.js";
import { compValue, fmtComp, critGap, weightLabel, groupTitle, gvaPerJob, GVA_FACTOR, GVA_DIR_TEXT } from "./similarity.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const DEFAULT_METRICS = ["land.residential", "land.industry_commerce", "ruc.UN1", "density", "age.a65p", "cob.uk",
  "eco.employed", "qual.l4p", "dep.d0", "conn.overall", "gva.per_job"];

let chosen = new Set(DEFAULT_METRICS);
let groups = [];          // [{name, colour, members, isSel, d, pop}]
let sim = null;           // similarity result (criteria used, options), or null
let lastRows = [];
let tab = "areas";

export function openReport(g, simResult) {
  groups = g;
  sim = simResult;
  // The GVA per job condition is part of how groups were chosen, so always chart it
  if (sim?.options?.gvaDir) chosen.add("gva.per_job");
  document.getElementById("report").hidden = false;
  renderPicker();
  showTab(tab);
  document.getElementById("report-close").focus();
}
export function closeReport() { document.getElementById("report").hidden = true; hideTip(); }
export function isOpen() { return !document.getElementById("report").hidden; }
export function rerender() { if (isOpen()) { renderAreas(); renderCharts(); } }

export function showTab(t) {
  tab = t;
  document.getElementById("section-areas").hidden = t !== "areas";
  document.getElementById("section-metrics").hidden = t !== "metrics";
  document.getElementById("tab-areas").setAttribute("aria-selected", String(t === "areas"));
  document.getElementById("tab-metrics").setAttribute("aria-selected", String(t === "metrics"));
  // Render after the section is visible so widths can be measured
  if (t === "areas") renderAreas(); else renderCharts();
}

// ---- Section 1: areas and similarity ------------------------------------------------------
const gapLabel = (g) => g == null ? "n/a" : g < 0.25 ? "very close" : g < 0.5 ? "close" : g < 1 ? "moderate gap" : "large gap";
const fmtGva = (v) => fmt({ kind: "rate", prefix: "£", dp: 0 }, v);
const popOf = (idx) => idx.reduce((a, i) => a + (D.values.density.num[i] || 0), 0);

function msoaTable(idx) {
  return `<table class="tbl"><thead><tr><th>MSOA</th><th>Name</th><th>Local authority</th><th class="num">Residents</th></tr></thead><tbody>
    ${idx.map((i) => `<tr><td>${esc(D.msoa.code[i])}</td><td>${esc(displayName(i))}<div class="muted">${esc(D.msoa.ons[i])}</div></td>
      <td>${esc(D.msoa.ladnm[i])}</td><td class="num">${Math.round(D.values.density.num[i]).toLocaleString("en-GB")}</td></tr>`).join("")}
    </tbody></table>`;
}

function renderAreas() {
  const host = document.getElementById("areas-main");
  if (!host || document.getElementById("section-areas").hidden) return;
  const selG = groups.find((g) => g.isSel);
  const others = groups.filter((g) => !g.isSel);
  const badge = (g) => g.isSel ? `<span class="badge sel">S</span>` : `<span class="badge" style="background:${g.colour}">${g.name.replace(/\D/g, "")}</span>`;

  let intro;
  if (!sim || !others.length) {
    intro = `<p>No similar groups yet. Select 3 to 5 neighbouring MSOAs and use <b>Find similar groups</b> in the side panel to add comparison groups to this report.</p>`;
  } else {
    const crit = sim.active.map((c) => `<li><b>${esc(c.label)}</b> (${weightLabel(c.w).toLowerCase()} weight)${c.help ? ": " + esc(c.help) : ""}</li>`).join("");
    const opts = [sim.options.sameLad ? "groups in the same local authority as your selection were excluded" : "",
      sim.options.popOpt ? "groups had to be within ±25% of your selection's population" : "",
      sim.options.gvaDir ? `groups had to have GVA per job ${GVA_DIR_TEXT[sim.options.gvaDir]} than your selection's ${fmtGva(sim.gvaSel)} (a fixed factor of ${GVA_FACTOR} either way, on each group's total GVA divided by its total jobs, 2023)` : ""].filter(Boolean);
    intro = `<p><b>How the comparison groups were chosen.</b> Your ${sim.k} MSOAs were combined into one profile by adding up their residents and land, then compared on these criteria:</p>
      <ul>${crit}</ul>
      <p>Each criterion is measured relative to all MSOAs (in standard deviations, so different criteria are comparable). Starting from every eligible MSOA, the tool grew groups of ${sim.k} neighbouring MSOAs, at each step adding the neighbour that kept the group's combined profile closest to yours, with a small penalty for straggly shapes. Groups were ranked by <b>distance</b>, the weighted average gap across the criteria (0 = identical; below about 0.3 is a close match). The 5 best groups that don't overlap each other or touch your selection are shown${opts.length ? "; " + opts.join(" and ") : ""}. ${sim.candidates.toLocaleString("en-GB")} candidate groups were compared.</p>
      ${sim.notes.length ? `<p class="warn">${sim.notes.map(esc).join(" ")}</p>` : ""}`;
  }

  const critTable = (g) => {
    if (!sim) return "";
    const rows = sim.active.flatMap((c) => {
      const gap = critGap(c, selG.members, g.members);
      return c.comps.map((f, k) => {
        const a = compValue(f, selG.members), b = compValue(f, g.members);
        return `<tr><td>${esc(f.label)}${f.note ? ` <span class='muted'>(${esc(f.note)})</span>` : ""}</td>
          <td class="num">${fmtComp(f, a?.display)}</td><td class="num">${fmtComp(f, b?.display)}</td>
          ${k === 0 ? `<td rowspan="${c.comps.length}"><span class="gap-pill">${gap == null ? "n/a" : gap.toFixed(2)} · ${gapLabel(gap)}</span></td>` : ""}</tr>`;
      });
    }).join("");
    return `<table class="tbl"><thead><tr><th>Criterion</th><th class="num">Your selection</th><th class="num">${esc(g.name)}</th><th>Gap (SD)</th></tr></thead><tbody>${rows}${gvaCondRow(g)}</tbody></table>`;
  };
  // GVA per job condition: the group's value, its % difference and whether it meets the rule
  const gvaCondRow = (g) => {
    const dir = sim?.options?.gvaDir;
    if (!dir) return "";
    const a = sim.gvaSel, b = gvaPerJob(g.members);
    const pct = b == null ? null : Math.round((b / a - 1) * 100);
    const ok = b != null && (dir > 0 ? b >= a * GVA_FACTOR : b <= a / GVA_FACTOR);
    return `<tr class="cond-row"><td>GVA per job <span class='muted'>(condition: ${esc(GVA_DIR_TEXT[dir])})</span></td>
      <td class="num">${fmtGva(a)}</td><td class="num">${fmtGva(b)}</td>
      <td><span class="gap-pill ${ok ? "ok" : "bad"}">${pct == null ? "n/a" : `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)}%`} · ${ok ? "✓ meets" : "✗ fails"}</span></td></tr>`;
  };

  // The selection's own profile on the criteria (vs E&W), so its card has the same four
  // parts as the group cards and the MSOA lists line up.
  const ewComp = (f) => {
    let a = 0, b = 0;
    for (let i = 0; i < D.n; i++) if (f.num[i] != null && f.den[i] != null) { a += f.num[i]; b += f.den[i]; }
    return b ? ((f.mult ?? 100) * a) / b : null;
  };
  const selProfile = !sim ? "<div></div>" : `<table class="tbl"><thead><tr><th>Criterion</th><th class="num">Your selection</th><th class="num">${sim.active.some((c) => c.coverage === "E") ? "E&amp;W / England" : "E&amp;W"}</th></tr></thead><tbody>
    ${sim.active.flatMap((c) => c.comps.map((f) => `<tr><td>${esc(f.label)}${f.note ? ` <span class='muted'>(${esc(f.note)})</span>` : ""}</td>
      <td class="num">${fmtComp(f, compValue(f, selG.members)?.display)}</td><td class="num">${fmtComp(f, ewComp(f))}</td></tr>`)).join("")}
    ${sim.options?.gvaDir ? `<tr class="cond-row"><td>GVA per job <span class='muted'>(condition: groups ${esc(GVA_DIR_TEXT[sim.options.gvaDir])})</span></td>
      <td class="num">${fmtGva(sim.gvaSel)}</td><td class="num">${fmtGva(gvaPerJob([...Array(D.n).keys()]))}</td></tr>` : ""}
    </tbody></table>`;

  host.innerHTML = `<div class="areas-intro">${intro}</div>
    <div class="group-cards">
      <div class="group-card"><h4>${badge(selG)} Your selection</h4>
        <div class="meta">${esc(groupTitle(selG.members))} · ${selG.members.length} MSOAs · ${Math.round(popOf(selG.members)).toLocaleString("en-GB")} residents</div>
        ${selProfile}
        ${msoaTable(selG.members)}</div>
      ${others.map((g, k) => `<div class="group-card"><h4>${badge(g)} ${esc(g.name)}: ${esc(groupTitle(g.members))}</h4>
        <div class="meta">Rank ${k + 1} · distance ${g.d.toFixed(2)} (${gapLabel(g.d)}) · ${Math.round(g.pop).toLocaleString("en-GB")} residents</div>
        ${critTable(g)}
        ${msoaTable(g.members)}</div>`).join("")}
    </div>`;
}

function renderPicker() {
  const box = document.getElementById("metric-picker");
  box.innerHTML = D.datasets.map((ds) => `
    <h3>${esc(ds.label)} ${ds.coverage === "E" ? `<span class="coverage">(England only)</span>` : ""}</h3>
    ${metricsOf(ds).map((m) => `<label><input type="checkbox" value="${m.id}" ${chosen.has(m.id) ? "checked" : ""}> ${esc(m.label)}</label>`).join("")}
  `).join("");
  box.querySelectorAll("input").forEach((cb) => cb.addEventListener("change", () => {
    if (cb.checked) chosen.add(cb.value); else chosen.delete(cb.value);
    renderCharts();
  }));
}

function renderLegend() {
  document.getElementById("report-legend").innerHTML = `
    ${groups.map((g) => `<span class="k"><span class="badge ${g.isSel ? "sel" : ""}" style="${g.isSel ? "" : `background:${g.colour}`}">${g.isSel ? "S" : g.name.replace(/\D/g, "")}</span>${esc(g.name)}</span>`).join("")}
    <span class="k"><svg width="16" height="12"><circle cx="8" cy="6" r="5" fill="#888"/></svg>Group value (combined counts)</span>
    <span class="k"><svg width="16" height="12"><circle cx="8" cy="6" r="3.5" fill="none" stroke="#888" stroke-width="1.5"/></svg>Individual MSOAs</span>
    <span class="k"><svg width="22" height="12"><rect x="0" y="1" width="22" height="10" fill="var(--band-outer)"/><rect x="6" y="1" width="10" height="10" fill="var(--band-inner)"/></svg>All MSOAs: middle 80% / middle 50%</span>
    <span class="k"><svg width="12" height="14"><line x1="6" y1="0" x2="6" y2="14" stroke="var(--ink)" stroke-width="2"/></svg>Median MSOA (every MSOA counts equally)</span>
    <span class="k"><svg width="6" height="14"><line x1="3" y1="0" x2="3" y2="14" stroke="var(--ink)" stroke-width="2" stroke-dasharray="3 2"/></svg>E&amp;W overall (all residents / households / land added up)</span>`;
}

// Chart width depends only on the report's width (not on which metrics are shown, or
// whether a scrollbar is present: .report-main reserves the scrollbar gutter).
function chartWidth() {
  const main = document.getElementById("metrics-main");
  const cs = getComputedStyle(main);
  const w = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  return Math.max(480, Math.floor(w));
}

function renderCharts() {
  if (document.getElementById("section-metrics").hidden) return;
  renderLegend();
  const host = document.getElementById("report-charts");
  const metrics = allMetrics().filter((m) => chosen.has(m.id));
  lastRows = [];
  if (!metrics.length) { host.innerHTML = `<p class="empty">Pick one or more metrics on the left.</p>`; return; }
  const width = chartWidth();
  host.innerHTML = metrics.map((m) => chartHTML(m, width)).join("");
  host.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (e) => showTip(e, el.dataset.tip));
    el.addEventListener("mouseleave", hideTip);
  });
}

function chartHTML(m, W) {
  const ds = D.dsById[m.ds];
  const ew = ewStats(m);
  const rows = groups.map((g) => {
    const members = g.members.map((i) => ({ i, v: msoaValue(m, i) })).filter((x) => x.v != null);
    const gv = groupValue(m, g.members);
    return { g, members, value: gv.value, covered: gv.covered, sum: gv.sum };
  });
  // CSV rows
  rows.forEach((r) => lastRows.push({
    metric: m.label, dataset: ds.label, unit: m.unit, group: r.g.name, total: m.kind === "total" ? r.sum : null,
    msoas: r.g.members.map((i) => D.msoa.code[i]).join(";"),
    value: r.value, min: r.members.length ? Math.min(...r.members.map((x) => x.v)) : null,
    max: r.members.length ? Math.max(...r.members.map((x) => x.v)) : null,
    members: r.members.map((x) => x.v.toFixed(2)).join(";"),
    ew: ew.value, ew_p25: ew.p25, ew_p50: ew.p50, ew_p75: ew.p75
  }));

  // Scale
  const L = 190, R = 70, rowH = 28, top = 18;
  const plotW = W - L - R;
  const vals = [ew.p10, ew.p90, ew.value, ...rows.flatMap((r) => [r.value, ...r.members.map((x) => x.v)])].filter((v) => v != null);
  let sx, ticks;
  if (m.log) {
    const pos = vals.filter((v) => v > 0);
    const lo = Math.max(Math.min(...pos) * 0.8, Math.max(...pos) / 1e6), hi = Math.max(...pos) * 1.25;
    const a = Math.log10(lo), b = Math.log10(hi);
    sx = (v) => L + (plotW * (Math.log10(Math.max(v, lo)) - a)) / (b - a);
    ticks = logTicks(lo, hi);
  } else {
    let hi = Math.max(...vals);
    const step = hi > 60 ? 20 : hi > 30 ? 10 : hi > 12 ? 5 : hi > 5 ? 2 : 1;
    hi = Math.min(100, Math.ceil((hi * 1.05) / step) * step);
    sx = (v) => L + (plotW * v) / hi;
    ticks = []; for (let t = 0; t <= hi + 1e-9; t += step) ticks.push(t);
  }
  const H = top + rowH * (rows.length + 1) + 22;
  const y = (k) => top + rowH * k + rowH / 2;
  const totalRows = rows.length + 1;
  let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(m.label)} by group">`;
  // E&W bands across all rows
  s += `<rect x="${sx(ew.p10)}" y="${top}" width="${Math.max(1, sx(ew.p90) - sx(ew.p10))}" height="${rowH * totalRows}" fill="var(--band-outer)"/>`;
  s += `<rect x="${sx(ew.p25)}" y="${top}" width="${Math.max(1, sx(ew.p75) - sx(ew.p25))}" height="${rowH * totalRows}" fill="var(--band-inner)" opacity=".6"/>`;
  // grid + ticks
  ticks.forEach((t) => {
    s += `<line x1="${sx(t)}" x2="${sx(t)}" y1="${top}" y2="${top + rowH * totalRows}" stroke="var(--grid)" stroke-width="1"/>`;
    s += `<text x="${sx(t)}" y="${H - 6}" font-size="11" fill="var(--muted)" text-anchor="middle">${fmtTick(m, t)}</text>`;
  });
  // E&W line
  s += `<line x1="${sx(ew.value)}" x2="${sx(ew.value)}" y1="${top - 6}" y2="${top + rowH * totalRows}" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="3 2"/>`;
  s += `<text x="${sx(ew.value)}" y="${top - 8}" font-size="11" fill="var(--ink-2)" text-anchor="middle">${ds.coverage === "E" ? "England" : "E&amp;W"} overall ${fmt(m, ew.value)}</text>`;

  rows.forEach((r, k) => {
    const yy = y(k);
    const col = r.g.isSel ? "var(--ink)" : r.g.colour;
    if (k % 2 === 0) s += `<rect x="0" y="${yy - rowH / 2}" width="${L - 8}" height="${rowH}" fill="transparent"/>`;
    s += `<text x="${L - 10}" y="${yy + 4}" font-size="12" fill="var(--ink)" text-anchor="end" font-weight="${r.g.isSel ? 700 : 400}">${esc(r.g.name)}</text>`;
    if (r.value == null) {
      s += `<text x="${L + 4}" y="${yy + 4}" font-size="12" fill="var(--muted)">${esc(coverageNote(ds) || "No data")}</text>`;
      return;
    }
    if (r.members.length > 1) {
      const mn = Math.min(...r.members.map((x) => x.v)), mx = Math.max(...r.members.map((x) => x.v));
      s += `<line x1="${sx(mn)}" x2="${sx(mx)}" y1="${yy}" y2="${yy}" stroke="${col}" stroke-width="2" stroke-linecap="round" opacity=".7"/>`;
    }
    r.members.forEach((x) => {
      s += `<circle cx="${sx(x.v)}" cy="${yy}" r="4" fill="var(--surface)" stroke="${col}" stroke-width="1.5"
        data-tip="${esc(displayName(x.i))} (${esc(D.msoa.code[x.i])})<br><b>${fmt(m, x.v)}</b>${unitSuffix(m)}"/>`;
    });
    s += `<circle cx="${sx(r.value)}" cy="${yy}" r="7" fill="${col}" stroke="var(--surface)" stroke-width="2"
      data-tip="<b>${esc(r.g.name)}</b>: ${fmt(m, r.value)}${unitSuffix(m)} (combined)${m.kind === "total" && r.sum != null ? "<br>Group total " + fmt(m, r.sum) : ""}${r.covered < r.g.members.length ? "<br>" + (r.g.members.length - r.covered) + " area(s) not covered" : ""}"/>`;
    s += `<text x="${W - R + 10}" y="${yy + 4}" font-size="12" fill="var(--ink)" font-weight="600">${fmt(m, r.value)}</text>`;
  });
  // E&W distribution row: box and whisker of all MSOAs
  const ye = y(rows.length);
  s += `<text x="${L - 10}" y="${ye + 4}" font-size="12" fill="var(--ink-2)" text-anchor="end">All ${ds.coverage === "E" ? "England" : "E&amp;W"} MSOAs (median ${fmt(m, ew.p50)})</text>`;
  s += `<line x1="${sx(ew.p10)}" x2="${sx(ew.p90)}" y1="${ye}" y2="${ye}" stroke="var(--ink-2)" stroke-width="1.5"/>`;
  s += `<rect x="${sx(ew.p25)}" y="${ye - 7}" width="${Math.max(1, sx(ew.p75) - sx(ew.p25))}" height="14" fill="var(--surface)" stroke="var(--ink-2)" stroke-width="1.5" rx="2"
    data-tip="All ${ew.count.toLocaleString("en-GB")} MSOAs<br>10th pct ${fmt(m, ew.p10)} · 25th ${fmt(m, ew.p25)}<br>median ${fmt(m, ew.p50)} · 75th ${fmt(m, ew.p75)} · 90th ${fmt(m, ew.p90)}"/>`;
  s += `<line x1="${sx(ew.p50)}" x2="${sx(ew.p50)}" y1="${ye - 7}" y2="${ye + 7}" stroke="var(--ink)" stroke-width="2"/>`;
  s += `<text x="${W - R + 10}" y="${ye + 4}" font-size="12" fill="var(--ink-2)">${fmt(m, ew.value)}</text>`;
  s += `</svg>`;
  const sub = `${esc(ds.label)} · ${esc(ds.universe)}${m.log ? " · log scale" : ""}${(m.kind === "rate" || m.kind === "total") && ds.type !== "ratio" ? " · " + esc(m.unit) : ""}${ds.coverage === "E" ? " · England only" : ""} · ${esc(ds.source)}`;
  return `<div class="metric-block"><h4>${esc(m.label)}</h4><div class="sub">${sub}</div>${s}</div>`;
}

const unitSuffix = (m) => (m.kind === "rate" || m.kind === "total" ? " " + esc(m.unit) : "");
// Log-axis ticks: 1-2-5 steps per decade; only powers of ten when that gives too many
function logTicks(lo, hi) {
  const all = [], decades = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    for (const f of [1, 2, 5]) {
      const t = +(f * 10 ** e).toPrecision(3);
      if (t >= lo && t <= hi) { all.push(t); if (f === 1) decades.push(t); }
    }
  }
  return all.length > 7 && decades.length >= 2 ? decades : all;
}

const tip = () => document.getElementById("tooltip");
function showTip(e, html) {
  const t = tip();
  t.innerHTML = html; t.hidden = false;
  const w = t.offsetWidth, h = t.offsetHeight;
  let x = e.clientX + 12, yy = e.clientY + 12;
  if (x + w > innerWidth - 8) x = e.clientX - w - 12;
  if (yy + h > innerHeight - 8) yy = e.clientY - h - 12;
  t.style.left = x + "px"; t.style.top = yy + "px";
}
function hideTip() { tip().hidden = true; }

export function downloadCSV() {
  // Build the rows even if the metric charts haven't been shown yet
  lastRows = [];
  allMetrics().filter((m) => chosen.has(m.id)).forEach((m) => chartHTML(m, 800));
  if (!lastRows.length) return;
  const cols = ["dataset", "metric", "unit", "group", "msoas", "value", "total", "min", "max", "members", "ew", "ew_p25", "ew_p50", "ew_p75"];
  const head = ["Dataset", "Metric", "Unit", "Group", "MSOA codes", "Group value (combined)", "Group total (totals only)", "Min MSOA", "Max MSOA", "MSOA values", "E&W value", "E&W MSOA 25th pct", "E&W MSOA median", "E&W MSOA 75th pct"];
  const q = (v) => {
    if (v == null) return "";
    if (typeof v === "number") return Number.isFinite(v) ? v.toFixed(3) : "";
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const csv = [head.join(","), ...lastRows.map((r) => cols.map((c) => q(r[c])).join(","))].join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `msoa-comparison-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
