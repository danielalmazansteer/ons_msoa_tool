# MSOA Explorer

An interactive map of Census 2021 data for the 7,264 MSOAs in England and Wales, inspired by ONS Census Maps. With it you can:

- **Map:** colour MSOAs by one dataset: age, country of birth, economic activity, highest qualification, household deprivation, population density, rural/urban class, land use, transport connectivity, economic output (GVA and jobs) or employment by industry.
- **Boundaries:** LAD boundaries show when zoomed out. Thin MSOA boundaries appear from zoom 9 upwards.
- **Hover:** hovering an MSOA outlines it and shows a fixed-size card with bars for each category, plus a tick for the England and Wales (E&W) average.
- **Select:** pick up to 5 neighbouring MSOAs and see them listed (code, House of Commons Library name, ONS name with LAD) with ✕ to remove. Combined statistics are calculated from summed counts.
- **Similar area groups:** with 3–5 neighbouring MSOAs selected, find the 5 best non-overlapping groups of the same number of neighbouring MSOAs with the closest profile.
- **Comparison report:** pick any number of metrics. For each one, the report shows the selection, each similar group and E&W, with:
  - the combined value for each group,
  - the individual member MSOAs,
  - the E&W MSOA distribution as bands and a box plot.

  You can download the report as CSV.

## Structure

```
pipeline/   R data pipeline (run once)
  00_setup.R            packages, sources, helpers
  01_fetch_boundaries.R MSOA 2021 boundaries + RUC 2021, LAD 2023, MSOA->LAD lookup, HoC Library names
  02_fetch_data.R       Census 2021 tables from Nomis + Land use in England 2022 (LSOA -> MSOA)
  02b_fetch_access_economy.R  DfT transport connectivity (LSOA, population-weighted), ONS small area GVA
                        (LSOA 2011 -> MSOA 2021), BRES employment (MSOA 2021)
  03_build.R            simplify (mapshaper), clip to coast, adjacency, write web/data/*
  run_all.R
web/        static site (no build step)
  index.html, css/, js/, data/
  config.example.js     defaults (no secrets)
  config.js             your local settings, incl. OS API key (git-ignored)
```

## Rebuild the data

1. **Install mapshaper (once).** From the project root, run:

   ```powershell
   cd pipeline; npm install; cd ..
   ```

   This installs the mapshaper command-line tool in `pipeline/node_modules`.

2. **Run the pipeline:**

   ```powershell
   & "$env:LOCALAPPDATA\Programs\R\R-4.5.2\bin\Rscript.exe" pipeline/run_all.R
   ```

Downloads are cached in `pipeline/raw/`. The pipeline checks its output in three ways:
- there are 7,264 MSOAs,
- every dataset's categories sum to its table total,
- the E&W population is about 59.6m.

## Run the tool

Browsers block module scripts and `fetch` on `file://`, so opening `index.html` directly from disk shows only "Loading data…". Serve the `web/` folder over http instead.

**From R (recommended).** This opens the browser automatically:

```powershell
& "$env:LOCALAPPDATA\Programs\R\R-4.5.2\bin\Rscript.exe" run_app.R
```

**From Node.** Use `npx.cmd` rather than `npx`, because PowerShell's execution policy can block `npx.ps1`:

```powershell
npx.cmd http-server web -p 8080 -c-1
```

Then open http://localhost:8080. Press Ctrl+C in that window to stop the server.

## Share and host

**Stage 1: GitHub Pages (testing and sharing with colleagues).** `.github/workflows/pages.yml` publishes the `web/` folder on every push to `main`. The public site always uses the OpenStreetMap basemap:
- `web/config.js` is git-ignored, so the OS key is never committed.
- The workflow refuses to deploy if any key appears in `web/`.

One-off setup:
1. Create an empty repository on GitHub.
2. Push this project to it.
3. In the repo, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
4. The site appears at `https://<user-or-org>.github.io/<repo>/`. Share that link.

Notes:
- **Commit `web/data/`.** The site needs those files. After re-running the pipeline, commit the updated files and push.
- **Who can see it.** A public repo means a public site. On GitHub Enterprise Cloud, Pages from a private repo can be limited to members of your organisation; check whether your corporate GitHub offers this.

**Stage 2: corporate hosting (e.g. Azure Static Web Apps) with the OS basemap.**
- **Upload.** Upload the same `web/` folder, plus a `config.js` created at deploy time with `OS_API_KEY` (and `BASEMAP: "auto"`). Don't commit that file.
- **Sign-in.** Put the site behind company (Entra ID) sign-in.
- **Key restrictions.** The key is still visible to signed-in users in their browser. Use a key dedicated to this tool, set usage alerts in the OS Data Hub, and restrict it by domain if the Data Hub offers that.
- **Hiding the key completely.** This needs a small server-side proxy (e.g. an Azure Function) that adds the key to tile requests.

## Basemap and OS API key

- **Choosing the basemap.** `BASEMAP` in `config.js`:
  - `"auto"` (default) uses OS when a key is set, otherwise OpenStreetMap.
  - `"osm"` always uses OpenStreetMap. Use this to preview locally exactly what the public site shows.

- **Setting the key.** Save your OS NGD API – Tiles key in `~/.Renviron` as `ONS_NGD_TILES_MSOA_API_KEY=...`, then run `Rscript pipeline/write_config.R`. This writes the git-ignored `web/config.js`. Re-run it whenever you rotate the key. Never commit or share the key.
- **Style.** The tool uses the NGD **Light** style (`light-3857`). To use another style (`3857` Outdoor, `blackwhite-3857`, `road-3857`), change `OS_STYLE_URL` in `config.example.js`.
- **Tile source rewrite.** The NGD style's tile source points at an OGC tile-set description, which MapLibre can't read. The app rewrites it to a `{z}/{y}/{x}` tile template when it loads.
- **Without a key.** The tool uses a key-free OpenStreetMap basemap (OpenFreeMap).
- **If the OS style fails to load.** This happens with an invalid key, or a plan without NGD access. The tool switches to the fallback basemap and shows a message.
- **The key is visible.** A key used in a browser can be seen by anyone using the page, so don't put it on a public site. Domain restrictions, where available, only stop casual reuse.

## Transport connectivity, GVA and employment

**Transport connectivity (DfT Transport Connectivity Metric 2025).**
- **What the score means.** Scores run from 0 to 100, where 100 is the best-connected place in England and Wales.
- **Categories.** The tool shows the overall score and the separate scores for walking, cycling, public transport and driving.
- **The overall score excludes the car.** DfT builds it from public transport (about 52%), walking (about 40%) and cycling (about 8%).
- **From LSOA to MSOA.** DfT publishes scores by LSOA 2021. Each MSOA's score is the population-weighted average of its LSOAs, using Census 2021 usual residents: `C_MSOA = Σ C_i·P_i / Σ P_i`. Groups and E&W are combined the same way.
- **Caveats:**
  - DfT labels these experimental statistics.
  - Travel times assume services run as timetabled.
  - Scores are relative to the best-connected place.
  - DfT says modes shouldn't be compared directly with each other.

**Economic output (GVA 2023).**
- **Source.** ONS UK small area GVA estimates, total GVA at current prices.
- **Geography conversion.** ONS publishes GVA on **2011** LSOAs. The pipeline converts it to 2021 MSOAs using the ONS exact LSOA 2011→2021 lookup:
  - Split and complex LSOAs (about 5%) have their GVA shared out by 2021 population.
  - The E&W total is preserved.
- **Measures:**
  - **GVA per job** = GVA ÷ BRES 2023 total employment.
  - **GVA per resident** = GVA ÷ Census 2021 usual residents.
  - **Total GVA** and **Jobs** are counts. For a group, the tool shows the **average per MSOA**, so groups sit on the same scale as single MSOAs; the group total is shown in tooltips and the CSV.
- **Caveats:**
  - GVA and jobs are counted where people work, not where they live. GVA per resident is therefore very high in city centres and business parks.
  - ONS publishes small-area GVA as official statistics in development, and the figures are volatile.

**Employment by industry (BRES, latest year).**
- **Source.** Business Register and Employment Survey, open access via Nomis, published directly for 2021 MSOAs.
- **Measure.** Total employment (employees plus working owners) in the 18 SIC 2007 broad industrial groups, shown as % of total employment.
- **Rounding.** Open-access BRES is rounded, so the denominator is the sum of the 18 groups. Small MSOAs show some rounding noise.
- **Coverage.** BRES excludes farm agriculture (SIC 01000).
- **Data card.** With 18 categories, the card uses a compact one-line-per-industry layout. Only the first series shows a printed value; use the report for exact values.

## Similarity method

- **Main criteria (on by default).**
  - **Developed land.** Share of land in developed use, on the DLUHC definition, which counts gardens as non-developed. High weight. England only.
  - **Residential land.** Homes plus their gardens. Medium weight. England only.
  - **Commercial and industrial land.** Offices, retail, industry, and storage and warehousing. Medium weight. England only.
  - **Settlement type.** The share of residents in urban areas and the share in smaller rural areas (RUC 2021). Larger rural is the remainder. High weight.
  - **Distance from a major town or city.** The share of residents in "further" areas (RUC 2021). Medium weight.
- **Mixed rural/urban classes.** Because both RUC criteria use residents' shares, a selection that spans several classes is matched to groups with a similar mix.
- **Other criteria (off by default).** Population density (log), transport connectivity (overall score), GVA per job (log), % aged 0–14, % aged 65+, % born outside the UK, % in employment, % Level 4+ qualifications, % of households deprived in 2+ dimensions, % agricultural land, and % forest/open land/water.
- **Scoring.** Each criterion is a ratio of summed counts, standardised as a z-score across all MSOAs. A criterion with two parts (settlement type) shares its weight between them.
- **Weights.** Each criterion can be set to Off, Low, Medium or High under "Similarity criteria".
- **Group profile.** A group's profile comes from its summed counts, not from averaging member percentages.
- **Search.** Every eligible MSOA is used as a seed. Each seed grows one neighbour at a time, always adding the neighbour that brings the group's combined profile closest to the selection's. A small penalty discourages straggly shapes.
- **Results.** Groups are ranked by weighted profile distance plus that shape penalty. The best 5 groups that don't overlap are returned.
  - **Distance** is the weighted average gap in standard deviations. 0 means an identical profile; below about 0.3 is a close match.
  - **Why 5:** they give a range of comparators while keeping the map, data card and report readable. Matches further down are progressively less similar. The number is set by `N_SIMILAR_GROUPS` in `config.example.js`.
- **Report reference lines.** The report's dashed line is the E&W overall value: all residents, households or land added up, then divided. The line in the box is the median MSOA, where every MSOA counts equally. They differ because MSOAs vary in size and the distributions are skewed.
- **Excluded areas.** The selected MSOAs and their direct neighbours are never included in results. Two optional filters are available: exclude the same LAD, and require a similar total population (±25%).
- **GVA per job vs your selection (optional).** You can ask for groups whose GVA per job is *clearly higher* or *clearly lower* than your selection's. The rule is fixed: a group's GVA per job (its total GVA divided by its total jobs, 2023) must be at least 1.25 times the selection's (25% or more higher) or at most 1/1.25 = 0.8 times (20% or more lower). That is a factor of 1.25 either way, about 0.7 standard deviations of log GVA per job across MSOAs, so small differences in volatile small-area GVA estimates don't count. The condition is applied to finished candidate groups before the best 5 are chosen. If fewer than 5 groups meet it, the tool says so and shows only those that do. When this option is on, the "GVA per job" similarity criterion is ignored, because matching on it would work against the condition.
- **Land use and Wales.** Land use covers England only. While a land-use feature is on, Welsh areas are left out of results. If the selection includes Welsh areas, land-use features are skipped.
- **Check the results.** Review the suggested groups for sense before using them in analysis.

## Sources and licences

- **ONS Open Geography Portal:** MSOA (Dec 2021) BFE boundaries with RUC 2021; LAD (Dec 2023) BGC; MSOA21→LAD23 lookup. Open Government Licence (OGL) v3. Contains OS data © Crown copyright and database right.
- **Census 2021 via Nomis:** tables TS007A, TS004, TS066, TS067, TS011 and TS006. OGL v3.
- **DLUHC, Land use in England 2022:** Table P405b (hectares by LSOA 2021). OGL v3. England only.
- **Department for Transport, Transport Connectivity Metric 2025:** LSOA 2021 scores. OGL v3.
- **ONS UK small area GVA estimates (1998 to 2023 edition):** LSOA 2011, plus the ONS LSOA 2011→2021 lookup. OGL v3.
- **ONS Business Register and Employment Survey (open access, via Nomis):** MSOA 2021 employment by broad industrial group. Nomis marks it "free for publication"; check the Nomis terms before reuse.
- **Census 2021 TS001 via Nomis:** LSOA usual residents, used for weighting. OGL v3.
- **House of Commons Library MSOA Names (v2):** Open Parliament Licence.
- **Basemap:** OS NGD API – Tiles (© Crown copyright), or OpenFreeMap / © OpenStreetMap contributors.
