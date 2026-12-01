import { D, msoaValue, ewStats } from "./data.js";

const CFG = window.MSOA_CONFIG;
// Sequential blue ramp (light -> dark); "no data" is a neutral grey
export const SEQ = ["#cde2fb", "#86b6ef", "#3987e5", "#1c5cab", "#0d366b"];
export const RUC_COLOURS = { UN1: "#0d366b", UF1: "#1c5cab", RLN1: "#3987e5", RLF1: "#6da7ec", RSN1: "#9ec5f4", RSF1: "#cde2fb" };
export const NO_DATA = "#cfcdc6";
// Similar-group identity colours (categorical slots 2-6); always shown with a number badge
export const GROUP_COLOURS = ["#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#6250d6"];

let map;
let hovered = null;
let groupMarkers = [];
let prevSel = new Set();
let prevGrp = new Map();
let handlers = {};

export function getMap() { return map; }

// OS NGD Tiles: the style's vector source points at an OGC tile-set description, not
// TileJSON, so fetch the style and rewrite that source as a plain {z}/{y}/{x} template.
async function loadOSStyle() {
  const res = await fetch(`${CFG.OS_STYLE_URL}?key=${encodeURIComponent(CFG.OS_API_KEY)}`);
  if (!res.ok) throw new Error(`OS style request failed (${res.status})`);
  const style = await res.json();
  for (const src of Object.values(style.sources || {})) {
    if (src.type === "vector" && src.url && src.url.includes("api.os.uk") && /\/tiles\/3857\/?(\?|$)/.test(src.url)) {
      const base = src.url.split("?")[0].replace(/\/$/, "");
      delete src.url;
      src.tiles = [`${base}/{z}/{y}/{x}`];
      src.minzoom = src.minzoom ?? 6;
      src.maxzoom = src.maxzoom ?? 19;
    }
  }
  return style;
}

export async function initMap(h) {
  handlers = h;
  let useOS = CFG.BASEMAP !== "osm" && !!CFG.OS_API_KEY;
  let style = CFG.FALLBACK_STYLE_URL;
  if (useOS) {
    try {
      style = await loadOSStyle();
    } catch (e) {
      console.warn("OS basemap unavailable, using fallback basemap:", e);
      handlers.onToast?.("OS basemap unavailable (check the API key or plan). Using the fallback basemap.");
      useOS = false;
    }
  }
  map = new maplibregl.Map({
    container: "map",
    style,
    center: [-2.3, 52.6],
    zoom: 5.8,
    minZoom: 5,
    maxZoom: 16,
    maxBounds: [[-9.5, 48.8], [4.5, 56.8]],
    attributionControl: { compact: true, customAttribution: D.meta.attribution.join(" · ") },
    transformRequest: (url) => {
      // Add the key to every OS request (tiles, sprites, glyphs)
      if (useOS && url.startsWith("https://api.os.uk/")) {
        const u = new URL(url);
        if (!u.searchParams.has("key")) u.searchParams.set("key", CFG.OS_API_KEY);
        return { url: u.toString() };
      }
      return { url };
    }
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
  map.on("style.load", () => { addLayers(); handlers.onStyleReady?.(); });
  return map;
}

// Insert our layers above every basemap fill/line layer but below the labels that come
// after them. (OS styles interleave some symbol layers early, so "first symbol" is too low.)
function firstSymbolLayer() {
  const layers = map.getStyle().layers || [];
  let lastShape = -1;
  layers.forEach((l, k) => { if (l.type !== "symbol") lastShape = k; });
  const l = layers.slice(lastShape + 1).find((x) => x.type === "symbol");
  return l ? l.id : undefined;
}

function addLayers() {
  if (map.getSource("msoa")) return;
  map.addSource("msoa", { type: "geojson", data: D.geo, promoteId: "i" });
  map.addSource("lad", { type: "geojson", data: D.lad });
  const before = firstSymbolLayer();

  map.addLayer({
    id: "msoa-fill", type: "fill", source: "msoa",
    paint: {
      "fill-color": ["to-color", ["coalesce", ["feature-state", "col"], NO_DATA]],
      "fill-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.88, 9, 0.75, 11, 0.55, 13, 0.4, 15, 0.32]
    }
  }, before);
  map.addLayer({
    id: "msoa-line", type: "line", source: "msoa", minzoom: 8,
    paint: {
      "line-color": "#3a3a38",
      "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.4, 14, 1.1],
      "line-opacity": ["interpolate", ["linear"], ["zoom"], 8.5, 0, 9.5, 0.7]
    }
  }, before);
  map.addLayer({
    id: "lad-line", type: "line", source: "lad",
    paint: {
      "line-color": "#262624",
      "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 8, 1.1, 12, 1.8],
      "line-opacity": ["interpolate", ["linear"], ["zoom"], 8.5, 0.9, 10, 0.35]
    }
  }, before);
  map.addLayer({
    id: "msoa-grp-line", type: "line", source: "msoa",
    paint: {
      "line-color": ["match", ["coalesce", ["feature-state", "grp"], 0],
        1, GROUP_COLOURS[0], 2, GROUP_COLOURS[1], 3, GROUP_COLOURS[2], 4, GROUP_COLOURS[3], 5, GROUP_COLOURS[4], "#000"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 2, 12, 3.5],
      "line-opacity": ["case", [">", ["coalesce", ["feature-state", "grp"], 0], 0], 1, 0]
    }
  });
  map.addLayer({
    id: "msoa-sel-fill", type: "fill", source: "msoa",
    paint: { "fill-color": "#ffffff", "fill-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0.18, 0] }
  });
  map.addLayer({   // white casing so the black outline reads on dark fills
    id: "msoa-sel-casing", type: "line", source: "msoa",
    paint: {
      "line-color": "#ffffff",
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 4.5, 12, 7],
      "line-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0.9, 0]
    }
  });
  map.addLayer({
    id: "msoa-sel-line", type: "line", source: "msoa",
    paint: {
      "line-color": "#0b0b0b",
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 2.2, 12, 4],
      "line-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 1, 0]
    }
  });
  map.addLayer({
    id: "msoa-hover-casing", type: "line", source: "msoa",
    paint: {
      "line-color": "#ffffff",
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 3.5, 12, 5],
      "line-opacity": ["case", ["boolean", ["feature-state", "hover"], false], 0.9, 0]
    }
  });
  map.addLayer({
    id: "msoa-hover-line", type: "line", source: "msoa",
    paint: {
      "line-color": "#0b0b0b",
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.5, 12, 2.5],
      "line-opacity": ["case", ["boolean", ["feature-state", "hover"], false], 1, 0]
    }
  });

  map.on("mousemove", "msoa-fill", (e) => {
    const f = e.features && e.features[0];
    if (!f) return;
    const i = f.id;
    if (hovered !== i) setHover(i);
    map.getCanvas().style.cursor = "pointer";
    handlers.onHover?.(i, e.originalEvent);
  });
  map.on("mouseleave", "msoa-fill", () => {
    setHover(null);
    map.getCanvas().style.cursor = "";
    handlers.onHover?.(null);
  });
  map.on("click", "msoa-fill", (e) => {
    const f = e.features && e.features[0];
    if (f) handlers.onClick?.(f.id);
  });
}

function setHover(i) {
  if (hovered != null) map.setFeatureState({ source: "msoa", id: hovered }, { hover: false });
  hovered = i;
  if (i != null) map.setFeatureState({ source: "msoa", id: i }, { hover: true });
}

// ---- Choropleth -----------------------------------------------------------------
// Returns legend info: {type:'seq', breaks, colours} or {type:'class', items}
export function colourBy(metric, ds) {
  if (!map.getSource("msoa")) return null;
  if (ds.type === "class") {
    const ruc = D.msoa.ruc;
    for (let i = 0; i < D.n; i++) map.setFeatureState({ source: "msoa", id: i }, { col: RUC_COLOURS[ruc[i]] || NO_DATA });
    return { type: "class", items: ds.cats.map((c) => ({ colour: RUC_COLOURS[c.key], label: c.label })) };
  }
  const st = ewStats(metric);
  const s = st.sorted;
  const qs = [0.2, 0.4, 0.6, 0.8].map((p) => s[Math.floor((s.length - 1) * p)]);
  const breaks = [s[0], ...qs, s[s.length - 1]];
  let missing = 0;
  for (let i = 0; i < D.n; i++) {
    const v = msoaValue(metric, i);
    let col = NO_DATA;
    if (v == null) missing++;
    else {
      let k = 0;
      while (k < 4 && v > qs[k]) k++;
      col = SEQ[k];
    }
    map.setFeatureState({ source: "msoa", id: i }, { col });
  }
  return { type: "seq", breaks, colours: SEQ, missing };
}

// ---- Selection & group outlines -------------------------------------------------------
export function showSelection(idx) {
  const now = new Set(idx);
  for (const i of prevSel) if (!now.has(i)) map.setFeatureState({ source: "msoa", id: i }, { sel: false });
  for (const i of now) map.setFeatureState({ source: "msoa", id: i }, { sel: true });
  prevSel = now;
}

export function showGroups(groups, onBadgeClick) {
  for (const [i] of prevGrp) map.setFeatureState({ source: "msoa", id: i }, { grp: 0 });
  prevGrp = new Map();
  groupMarkers.forEach((m) => m.remove());
  groupMarkers = [];
  groups.forEach((g, gi) => {
    for (const i of g.members) { map.setFeatureState({ source: "msoa", id: i }, { grp: gi + 1 }); prevGrp.set(i, gi + 1); }
    const lng = g.members.reduce((a, i) => a + D.msoa.lng[i], 0) / g.members.length;
    const lat = g.members.reduce((a, i) => a + D.msoa.lat[i], 0) / g.members.length;
    const el = document.createElement("div");
    el.className = "badge map-badge";
    el.style.background = GROUP_COLOURS[gi];
    el.textContent = gi + 1;
    el.title = `Similar group ${gi + 1}`;
    el.addEventListener("click", (ev) => { ev.stopPropagation(); onBadgeClick?.(gi); });
    groupMarkers.push(new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map));
  });
}

export function fitTo(bounds, maxZoom = 12) {
  map.fitBounds(bounds, { padding: 80, maxZoom, duration: 800 });
}
