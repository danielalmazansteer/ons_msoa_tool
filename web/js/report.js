import { D, allMetrics, metricsOf, msoaValue, groupValue, ewStats, fmt, displayName, coverageNote } from "./data.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const DEFAULT_METRICS = ["density", "ruc.UN1", "age.a65p", "cob.uk", "eco.employed", "qual.l4p", "dep.d0", "land.other_developed"];

let chosen = new Set(DEFAULT_METRICS);
let groups = [];          // [{name, colour, members, isSel}]
let lastRows = [];

export function openReport(g) {
  groups = g;
  renderPicker();
  renderCharts();
  document.getElementById("report").hidden = false;
  document.getElementById("report-close").focus();
}
export function closeReport() { document.getElementById("report").hidden = true; }
export function isOpen() { return !document.getElementById("report").hidden; }
export function rerender() { if (isOpen()) renderCharts(); }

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
    <span class="k"><svg width="22" height="12"><rect x="0" y="1" width="22" height="10" fill="var(--band-outer)"/><rect x="6" y="1" width="10" height="10" fill="var(--band-inner)"/></svg>E&amp;W MSOAs: middle 80% / middle 50%</span>
    <span class="k"><svg width="6" height="14"><line x1="3" y1="0" x2="3" y2="14" stroke="var(--ink)" stroke-width="2" stroke-dasharray="3 2"/></svg>E&amp;W value</span>`;
}

function renderCharts() {
  renderLegend();
  const host = document.getElementById("report-charts");
  const metrics = allMetrics().filter((m) => chosen.has(m.id));
  lastRows = [];
  if (!metrics.length) { host.innerHTML = `<p class="empty">Pick one or more metrics on the left.</p>`; return; }
  const width = Math.max(420, host.clientWidth || 800);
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
    return { g, members, value: gv.value, covered: gv.covered };
  });
  // CSV rows
  rows.forEach((r) => lastRows.push({
    metric: m.label, dataset: ds.label, unit: m.ratio ? m.unit : "%", group: r.g.name,
    msoas: r.g.members.map((i) => D.msoa.code[i]).join(";"),
    value: r.value, min: r.members.length ? Math.min(...r.members.map((x) => x.v)) : null,
    max: r.members.length ? Math.max(...r.members.map((x) => x.v)) : null,
    members: r.members.map((x) => x.v.toFixed(2)).join(";"),
    ew: ew.value, ew_p25: ew.p25, ew_p50: ew.p50, ew_p75: ew.p75
  }));

  // Scale
  const L = 170, R = 80, rowH = 28, top = 18;
  const plotW = W - L - R;
  const vals = [ew.p10, ew.p90, ew.value, ...rows.flatMap((r) => [r.value, ...r.members.map((x) => x.v)])].filter((v) => v != null);
  let sx, ticks;
  if (m.ratio) {
    const lo = Math.max(1, Math.min(...vals) * 0.8), hi = Math.max(...vals) * 1.25;
    const a = Math.log10(lo), b = Math.log10(hi);
    sx = (v) => L + (plotW * (Math.log10(Math.max(v, lo)) - a)) / (b - a);
    ticks = [1, 10, 100, 1000, 10000, 100000].filter((t) => t >= lo && t <= hi);
    [3, 30, 300, 3000, 30000].forEach((t) => { if (t >= lo && t <= hi && ticks.length < 3) ticks.push(t); });
    ticks.sort((p, q) => p - q);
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
  let s = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${esc(m.label)} by group">`;
  // E&W bands across all rows
  s += `<rect x="${sx(ew.p10)}" y="${top}" width="${Math.max(1, sx(ew.p90) - sx(ew.p10))}" height="${rowH * totalRows}" fill="var(--band-outer)"/>`;
  s += `<rect x="${sx(ew.p25)}" y="${top}" width="${Math.max(1, sx(ew.p75) - sx(ew.p25))}" height="${rowH * totalRows}" fill="var(--band-inner)" opacity=".6"/>`;
  // grid + ticks
  ticks.forEach((t) => {
    s += `<line x1="${sx(t)}" x2="${sx(t)}" y1="${top}" y2="${top + rowH * totalRows}" stroke="var(--grid)" stroke-width="1"/>`;
    s += `<text x="${sx(t)}" y="${H - 6}" font-size="11" fill="var(--muted)" text-anchor="middle">${m.ratio ? t.toLocaleString("en-GB") : t + "%"}</text>`;
  });
  // E&W line
  s += `<line x1="${sx(ew.value)}" x2="${sx(ew.value)}" y1="${top - 6}" y2="${top + rowH * totalRows}" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="3 2"/>`;
  s += `<text x="${sx(ew.value)}" y="${top - 8}" font-size="11" fill="var(--ink-2)" text-anchor="middle">${ds.coverage === "E" ? "England" : "E&amp;W"} ${fmt(m, ew.value)}</text>`;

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
        data-tip="${esc(displayName(x.i))} (${esc(D.msoa.code[x.i])})<br><b>${fmt(m, x.v)}</b>${m.ratio ? " " + esc(m.unit) : ""}"/>`;
    });
    s += `<circle cx="${sx(r.value)}" cy="${yy}" r="7" fill="${col}" stroke="var(--surface)" stroke-width="2"
      data-tip="<b>${esc(r.g.name)}</b>: ${fmt(m, r.value)}${m.ratio ? " " + esc(m.unit) : ""} (combined)${r.covered < r.g.members.length ? "<br>" + (r.g.members.length - r.covered) + " area(s) not covered" : ""}"/>`;
    s += `<text x="${W - R + 10}" y="${yy + 4}" font-size="12" fill="var(--ink)" font-weight="600">${fmt(m, r.value)}</text>`;
  });
  // E&W distribution row: box and whisker of all MSOAs
  const ye = y(rows.length);
  s += `<text x="${L - 10}" y="${ye + 4}" font-size="12" fill="var(--ink-2)" text-anchor="end">${ds.coverage === "E" ? "England" : "England and Wales"} MSOAs</text>`;
  s += `<line x1="${sx(ew.p10)}" x2="${sx(ew.p90)}" y1="${ye}" y2="${ye}" stroke="var(--ink-2)" stroke-width="1.5"/>`;
  s += `<rect x="${sx(ew.p25)}" y="${ye - 7}" width="${Math.max(1, sx(ew.p75) - sx(ew.p25))}" height="14" fill="var(--surface)" stroke="var(--ink-2)" stroke-width="1.5" rx="2"
    data-tip="All ${ew.count.toLocaleString("en-GB")} MSOAs<br>10th pct ${fmt(m, ew.p10)} · 25th ${fmt(m, ew.p25)}<br>median ${fmt(m, ew.p50)} · 75th ${fmt(m, ew.p75)} · 90th ${fmt(m, ew.p90)}"/>`;
  s += `<line x1="${sx(ew.p50)}" x2="${sx(ew.p50)}" y1="${ye - 7}" y2="${ye + 7}" stroke="var(--ink)" stroke-width="2"/>`;
  s += `<text x="${W - R + 10}" y="${ye + 4}" font-size="12" fill="var(--ink-2)">${fmt(m, ew.value)}</text>`;
  s += `</svg>`;
  const sub = `${esc(ds.label)} · ${esc(ds.universe)}${m.ratio ? " · log scale" : ""}${ds.coverage === "E" ? " · England only" : ""} · ${esc(ds.source)}`;
  return `<div class="metric-block"><h4>${esc(m.label)}</h4><div class="sub">${sub}</div>${s}</div>`;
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
  if (!lastRows.length) return;
  const cols = ["dataset", "metric", "unit", "group", "msoas", "value", "min", "max", "members", "ew", "ew_p25", "ew_p50", "ew_p75"];
  const head = ["Dataset", "Metric", "Unit", "Group", "MSOA codes", "Group value (combined)", "Min MSOA", "Max MSOA", "MSOA values", "E&W value", "E&W MSOA 25th pct", "E&W MSOA median", "E&W MSOA 75th pct"];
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
