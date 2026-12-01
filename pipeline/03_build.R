# 03 Build web data -------------------------------------------------------------
# Inputs : pipeline/intermediate/*.rds (from 01 and 02)
# Outputs: web/data/boundaries.topo.json  TopoJSON with layers
#             msoa: simplified, coastline-clipped MSOA polygons (props: i, c)
#             lad : LAD 2023 polygons dissolved from the MSOAs (props: lad)
#          web/data/metrics.json   columnar attributes + counts per dataset (aligned with i)
#          web/data/adjacency.json neighbour index lists (shared boundary, not corner-only)
source("pipeline/00_setup.R")

KEEP <- 0.03   # share of vertices kept by Visvalingam simplification (topology-preserving)

msoa   <- readRDS(file.path(int_dir, "msoa_geom.rds"))
lad    <- readRDS(file.path(int_dir, "lad_geom.rds"))
lookup <- readRDS(file.path(int_dir, "msoa_lookup.rds"))
values <- readRDS(file.path(int_dir, "values.rds"))
values <- bind_rows(values, readRDS(file.path(int_dir, "values_extra.rds")))   # conn, gva, emp (02b)
xmeta  <- readRDS(file.path(int_dir, "extra_meta.rds"))
dens   <- readRDS(file.path(int_dir, "density.rds"))

# Stable order: by MSOA code. i = 0-based index used everywhere in the front end.
msoa <- msoa |> arrange(code)
lookup <- lookup[match(msoa$code, lookup$code), ]
stopifnot(identical(lookup$code, msoa$code))

# 1. Simplify (shared edges simplified once, so neighbours stay aligned) -------
simp_file <- file.path(int_dir, sprintf("msoa_simplified_%s.rds", KEEP))
# The mapshaper CLI (installed in pipeline/node_modules via `npm install`) handles the
# ~200 MB full-resolution boundaries; rmapshaper's in-R V8 engine runs out of memory.
ms_bin <- file.path(root, "pipeline", "node_modules", ".bin",
                    if (.Platform$OS.type == "windows") "mapshaper-xl.cmd" else "mapshaper-xl")
if (!file.exists(ms_bin)) stop("mapshaper not found: run `npm install` in pipeline/ first")
if (!file.exists(simp_file)) {
  msg("Simplifying", nrow(msoa), "MSOAs with mapshaper (keep =", KEEP, ")...")
  src <- file.path(int_dir, "msoa_full_27700.geojson")
  dst <- file.path(int_dir, "msoa_simplified_27700.geojson")
  if (file.exists(src)) file.remove(src)
  st_write(msoa["code"], src, driver = "GeoJSON", quiet = TRUE,
           layer_options = c("COORDINATE_PRECISION=1", "RFC7946=NO"))
  status <- system2(ms_bin, c("8gb", shQuote(src), "-simplify", "visvalingam", "weighted",
                              paste0(KEEP * 100, "%"), "keep-shapes",
                              "-o", "precision=0.1", shQuote(dst), "force"))
  if (status != 0) stop("mapshaper failed")
  s <- st_read(dst, quiet = TRUE)
  st_crs(s) <- 27700
  saveRDS(s, simp_file)
}
ms <- readRDS(simp_file)
ms <- ms[match(msoa$code, ms$code), ]
stopifnot(identical(ms$code, msoa$code))
ms <- st_make_valid(ms)

# 2. Clip to the coastline (BFE extends into estuaries / sea) -------------------
msg("Clipping to coastline...")
coast <- st_union(lad) |> st_make_valid()
inside <- lengths(st_within(ms, coast)) > 0
msg(sum(!inside), "MSOAs touch the coast and are clipped")
clipped <- suppressWarnings(st_intersection(ms[!inside, ], coast))
clipped <- suppressWarnings(st_collection_extract(clipped, "POLYGON", warn = FALSE))
clipped <- clipped |> group_by(code) |> summarise(.groups = "drop")
# Replace geometry only where clipping left a polygon (otherwise keep the original)
hit <- match(ms$code, clipped$code)
use <- !inside & !is.na(hit)
st_geometry(ms)[use] <- st_geometry(clipped)[hit[use]]
msg(sum(!inside & is.na(hit)), "coastal MSOAs kept unclipped (clip left no polygon)")
ms <- ms |> st_make_valid() |> st_collection_extract("POLYGON", warn = FALSE) |>
  group_by(code) |> summarise(.groups = "drop") |>
  st_collection_extract("POLYGON", warn = FALSE) |>          # union can re-create collections
  group_by(code) |> summarise(.groups = "drop") |> st_cast("MULTIPOLYGON", warn = FALSE)
stopifnot(all(st_geometry_type(ms) == "MULTIPOLYGON"))
ms <- ms[match(msoa$code, ms$code), ]
stopifnot(identical(ms$code, msoa$code), !any(st_is_empty(ms)))
stopifnot(nrow(ms) == 7264, !any(st_is_empty(ms)))

# 3. Adjacency: neighbours share a boundary line (dimension 1), not just a point ---
msg("Computing adjacency...")
adj <- st_relate(ms, ms, pattern = "F***1****")
adj <- lapply(adj, function(x) as.integer(x - 1L))       # 0-based
n_nb <- lengths(adj)
msg("Neighbours per MSOA: min", min(n_nb), "median", median(n_nb), "max", max(n_nb))
if (any(n_nb == 0)) msg("MSOAs without neighbours (islands):",
                        paste(ms$code[n_nb == 0], collapse = ", "))

# 4. Centroids --------------------------------------------------------------------
pos <- st_point_on_surface(ms)
xy  <- st_coordinates(pos) / 1000                       # BNG km (for compactness)
ll  <- st_coordinates(st_transform(pos, 4326))

# 6. Attribute tables (columnar, aligned with i) ------------------------------------
idx <- setNames(seq_len(nrow(ms)), ms$code)
col_of <- function(ds, key, digits = 0) {
  v <- rep(NA_real_, nrow(ms))
  d <- values |> filter(dataset == ds, key == !!key)
  v[idx[d$code]] <- round(d$value, digits)
  v
}
dataset_values <- function(ds, keys, digits = 0) {
  setNames(lapply(keys, \(k) col_of(ds, k, digits)), keys)
}

# Short labels for the 18 BRES broad industrial groups (the data card has little room)
EMP_SHORT <- list(agri = "Agriculture, forestry & fishing", mining = "Mining & utilities", manuf = "Manufacturing",
  constr = "Construction", motor = "Motor trades", wholesale = "Wholesale", retail = "Retail",
  transport = "Transport & storage", accom = "Accommodation & food", info = "Information & communication",
  finance = "Finance & insurance", property = "Property", prof = "Professional & scientific",
  admin = "Business admin & support", public = "Public admin & defence", educ = "Education",
  health = "Health", arts = "Arts, recreation & other")
# The keys were assigned by code order in 02b; check they match the Nomis labels
stopifnot(all(mapply(function(k, l) grepl(substr(EMP_SHORT[[k]], 1, 5), l, ignore.case = TRUE),
                     xmeta$emp_labels$key, xmeta$emp_labels$label)))

DATASETS <- list(
  list(id = "age", label = "Age", universe = "All usual residents", type = "share", coverage = "EW",
       source = "Census 2021, TS007A", default = "a65p",
       cats = list(list(key = "a0_14", label = "Aged 0 to 14"), list(key = "a15_24", label = "Aged 15 to 24"),
                   list(key = "a25_44", label = "Aged 25 to 44"), list(key = "a45_64", label = "Aged 45 to 64"),
                   list(key = "a65p", label = "Aged 65 and over"))),
  list(id = "cob", label = "Country of birth", universe = "All usual residents", type = "share", coverage = "EW",
       source = "Census 2021, TS004", default = "uk",
       cats = list(list(key = "uk", label = "Born in the UK"), list(key = "europe", label = "Born elsewhere in Europe"),
                   list(key = "row", label = "Born outside Europe"))),
  list(id = "eco", label = "Economic activity", universe = "Usual residents aged 16+", type = "share", coverage = "EW",
       source = "Census 2021, TS066", default = "employed",
       cats = list(list(key = "employed", label = "In employment"), list(key = "unemployed", label = "Unemployed"),
                   list(key = "retired", label = "Retired"), list(key = "student", label = "Student (inactive)"),
                   list(key = "other_inactive", label = "Other inactive"))),
  list(id = "qual", label = "Highest qualification", universe = "Usual residents aged 16+", type = "share", coverage = "EW",
       source = "Census 2021, TS067", default = "l4p",
       cats = list(list(key = "none", label = "No qualifications"), list(key = "l1_2", label = "Level 1, entry or Level 2"),
                   list(key = "appr", label = "Apprenticeship"), list(key = "l3", label = "Level 3"),
                   list(key = "l4p", label = "Level 4 or above"), list(key = "other", label = "Other"))),
  list(id = "dep", label = "Household deprivation", universe = "All households", type = "share", coverage = "EW",
       source = "Census 2021, TS011", default = "d0",
       cats = list(list(key = "d0", label = "Not deprived"), list(key = "d1", label = "Deprived in 1 dimension"),
                   list(key = "d2", label = "Deprived in 2 dimensions"), list(key = "d3p", label = "Deprived in 3 or 4 dimensions"))),
  list(id = "density", label = "Population density", universe = "Usual residents per km²", type = "ratio", coverage = "EW",
       source = "Census 2021, TS006", unit = "people per km²"),
  list(id = "ruc", label = "Rural-urban classification", universe = "All usual residents (share living in each class)",
       type = "class", coverage = "EW", source = "ONS Rural-Urban Classification 2021", default = "UN1",
       cats = list(list(key = "UN1", label = "Urban: nearer to a major town or city"),
                   list(key = "UF1", label = "Urban: further from a major town or city"),
                   list(key = "RLN1", label = "Larger rural: nearer to a major town or city"),
                   list(key = "RLF1", label = "Larger rural: further from a major town or city"),
                   list(key = "RSN1", label = "Smaller rural: nearer to a major town or city"),
                   list(key = "RSF1", label = "Smaller rural: further from a major town or city"))),
  list(id = "land", label = "Land use", universe = "Total land area (hectares)", type = "share", coverage = "E",
       source = "DLUHC Land use in England 2022, Table P405b", default = "residential",
       cats = list(list(key = "residential", label = "Residential (homes and gardens)"),
                   list(key = "industry_commerce", label = "Commercial and industrial"),
                   list(key = "other_developed", label = "Other developed (roads, community, utilities)"),
                   list(key = "agriculture", label = "Agriculture"),
                   list(key = "forest_open_water", label = "Forest, open land and water"),
                   list(key = "other_open", label = "Outdoor recreation, undeveloped and vacant"))),
  # Population-weighted mean of LSOA scores: stored as sum(score x pop) per key, denom = pop
  list(id = "conn", label = "Transport connectivity", type = "score", coverage = "EW",
       universe = "Score 0–100 (100 = best-connected place), population-weighted",
       source = "DfT Transport Connectivity Metric 2025 (LSOA, population-weighted to MSOA)", default = "overall",
       cats = list(list(key = "overall", label = "Overall connectivity (walk, cycle, public transport; excludes car)",
                        short = "Overall (excl. car)"),
                   list(key = "walk", label = "Connectivity by walking", short = "Walking"),
                   list(key = "cycle", label = "Connectivity by cycling", short = "Cycling"),
                   list(key = "pt", label = "Connectivity by public transport", short = "Public transport"),
                   list(key = "car", label = "Connectivity by car", short = "Driving"))),
  # Workplace-based GVA (ONS small area, LSOA 2011 -> MSOA 2021) and BRES jobs.
  # kind total = sum / number of MSOAs (shown as the average per MSOA for groups)
  list(id = "gva", label = paste0("Economic output (GVA ", xmeta$gva_year, ")"), type = "measures", coverage = "EW",
       universe = "Workplace-based (GVA at current prices; jobs from BRES)",
       source = paste0("ONS small area GVA estimates (", xmeta$gva_year, "); BRES ", xmeta$gva_year,
                       " total employment; Census 2021 residents"), default = "per_job",
       cats = list(list(key = "per_job", label = "GVA per job", short = "GVA per job", kind = "rate",
                        num = "gva_m", den = "jobs", mult = 1e6, unit = "£ per job", prefix = "£", dp = 0),
                   list(key = "per_res", label = "GVA per resident", short = "GVA per resident", kind = "rate",
                        num = "gva_m", den = "pop", mult = 1e6, unit = "£ per resident", prefix = "£", dp = 0),
                   list(key = "total", label = "Total GVA (£m; average per MSOA for groups)", short = "Total GVA (£m)",
                        kind = "total", num = "gva_m", den = "n", unit = "£m per MSOA", prefix = "£", dp = 1),
                   list(key = "jobs", label = paste0("Jobs (BRES ", xmeta$gva_year, " total employment; average per MSOA for groups)"),
                        short = "Jobs", kind = "total", num = "jobs", den = "n", unit = "jobs per MSOA", dp = 0))),
  list(id = "emp", label = paste0("Employment by industry (BRES ", xmeta$bres_year, ")"), type = "share", coverage = "EW",
       universe = "Total employment (workplace-based)",
       source = paste0("ONS Business Register and Employment Survey ", xmeta$bres_year,
                       " (open access, via Nomis); excludes farm agriculture"), default = "retail",
       cats = lapply(seq_len(nrow(xmeta$emp_labels)), function(k)
         list(key = xmeta$emp_labels$key[k], label = xmeta$emp_labels$label[k], short = EMP_SHORT[[xmeta$emp_labels$key[k]]])))
)

vals_out <- list()
for (d in DATASETS) {
  keys <- c("denom", vapply(d$cats, `[[`, "", "key"))
  if (d$id %in% c("age", "cob", "eco", "qual", "dep", "conn", "emp")) vals_out[[d$id]] <- dataset_values(d$id, keys)
  if (d$id == "land") vals_out$land <- dataset_values("land", c(keys, "x_gardens"), digits = 1)
}
vals_out$gva <- c(list(gva_m = col_of("gva", "gva_m", 3)), dataset_values("gva", c("jobs", "pop", "n")))
stopifnot(!anyNA(unlist(vals_out$conn)), !anyNA(unlist(vals_out$gva)), !anyNA(unlist(vals_out$emp)))
pop <- dens$pop[match(ms$code, dens$code)]
vals_out$density <- list(num = pop, den = round(dens$area_km2[match(ms$code, dens$code)], 4))
ruc_keys <- vapply(DATASETS[[7]]$cats, `[[`, "", "key")
stopifnot(all(lookup$ruc %in% ruc_keys))
vals_out$ruc <- c(list(denom = pop), setNames(lapply(ruc_keys, \(k) ifelse(lookup$ruc == k, pop, 0)), ruc_keys))

metrics <- list(
  meta = list(generated = format(Sys.Date()), n = nrow(ms),
              attribution = c("Source: Office for National Statistics licensed under the Open Government Licence v3.0",
                              "Contains OS data © Crown copyright and database right",
                              "Land use: DLUHC Land use in England 2022 (OGL v3.0)",
                              "Transport connectivity: Department for Transport, Transport Connectivity Metric 2025 (OGL v3.0)",
                              "GVA: ONS small area GVA estimates (OGL v3.0); jobs: ONS BRES open access via Nomis",
                              "MSOA names: House of Commons Library (Open Parliament Licence)")),
  msoa = list(code = ms$code, ons = lookup$ons_name, hcl = lookup$hcl_name,
              lad = lookup$lad_code, ladnm = lookup$lad_name, ruc = lookup$ruc,
              lng = round(ll[, 1], 5), lat = round(ll[, 2], 5),
              x = round(xy[, 1], 3), y = round(xy[, 2], 3)),
  datasets = DATASETS,
  values = vals_out
)

# 7. Validation -------------------------------------------------------------------
ew_pop <- sum(pop)
msg("E&W usual residents:", format(ew_pop, big.mark = ","))
msg("E&W % born outside UK:", round(100 * (1 - sum(vals_out$cob$uk) / sum(vals_out$cob$denom)), 1))
msg("Land use coverage:", sum(!is.na(vals_out$land$denom)), "MSOAs")
stopifnot(abs(ew_pop - 59597542) < 5000)
g <- vals_out$gva
msg("E&W overall connectivity:", round(sum(vals_out$conn$overall) / sum(vals_out$conn$denom), 1),
    "; MSOA range", paste(round(range(vals_out$conn$overall / vals_out$conn$denom), 1), collapse = " to "))
msg("E&W GVA £", round(sum(g$gva_m)), "m; per resident £", round(1e6 * sum(g$gva_m) / sum(g$pop)),
    "; per job £", round(1e6 * sum(g$gva_m) / sum(g$jobs)), "; jobs", format(sum(g$jobs), big.mark = ","))
msg("MSOAs with 0 jobs (GVA per job n/a):", sum(g$jobs == 0))

# 8. Write ---------------------------------------------------------------------
write_geo <- function(x, path) {
  if (file.exists(path)) file.remove(path)
  st_write(st_transform(x, 4326), path, driver = "GeoJSON", quiet = TRUE,
           layer_options = c("COORDINATE_PRECISION=5", "RFC7946=NO"))
  msg("Wrote", basename(path), round(file.size(path) / 1e6, 1), "MB")
}
# One TopoJSON with two layers (msoa, lad): shared boundaries are stored once, so it is
# much smaller than GeoJSON. LADs are dissolved from MSOAs, so their lines match exactly.
geo_tmp <- file.path(int_dir, "msoa_final_4326.geojson")
write_geo(ms |> mutate(i = seq_len(n()) - 1L, lad = lookup$lad_code) |> select(i, c = code, lad), geo_tmp)
topo_out <- file.path(out_dir, "boundaries.topo.json")
status <- system2(ms_bin, c("2gb", shQuote(geo_tmp), "name=msoa",
                            "-dissolve", "lad", "+", "name=lad",
                            "-filter-fields", "target=msoa", "i,c",
                            "-o", "target=*", "format=topojson", "quantization=200000",
                            shQuote(topo_out), "force"))
if (status != 0) stop("mapshaper TopoJSON export failed")
msg("Wrote", basename(topo_out), round(file.size(topo_out) / 1e6, 1), "MB")
invisible(file.remove(list.files(out_dir, "\\.geojson$", full.names = TRUE)))
write_json(metrics, file.path(out_dir, "metrics.json"), auto_unbox = TRUE, na = "null", digits = NA)
write_json(adj, file.path(out_dir, "adjacency.json"))
msg("Wrote metrics.json", round(file.size(file.path(out_dir, "metrics.json")) / 1e6, 1), "MB")
msg("03 done")
