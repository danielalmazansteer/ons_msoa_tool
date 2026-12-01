// Default configuration. Do NOT put your API key in this file.
// Copy to config.js (which is git-ignored) and set OS_API_KEY there.
// Note: a key used in a browser is visible to anyone using the page, so restrict
// it to your hosting domain(s) in the OS Data Hub.
window.MSOA_CONFIG = Object.assign({
  // "auto" = OS basemap when OS_API_KEY is set, otherwise OpenStreetMap
  // "osm"  = always OpenStreetMap (what the public GitHub Pages site shows)
  BASEMAP: "auto",
  OS_API_KEY: "",
  // OS NGD API - Tiles style (EPSG:3857). Used only when OS_API_KEY is set.
  // Other styles: 3857 (Outdoor), blackwhite-3857, road-3857.
  OS_STYLE_URL: "https://api.os.uk/maps/vector/ngd/ota/v1/collections/ngd-base/styles/light-3857",
  // Key-free fallback basemap (OpenStreetMap data via OpenFreeMap).
  FALLBACK_STYLE_URL: "https://tiles.openfreemap.org/styles/positron",
  MAX_SELECTION: 5,
  MIN_SIMILARITY_SELECTION: 3,
  N_SIMILAR_GROUPS: 5
}, window.MSOA_CONFIG || {});
