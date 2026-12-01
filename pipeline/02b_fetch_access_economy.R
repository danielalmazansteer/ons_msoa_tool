# 02b Transport connectivity (DfT), small area GVA (ONS) and BRES employment ----
# All values stored as COUNTS / SUMS so any group of MSOAs can be summed then divided:
#   conn : sum(score x population) per mode, denom = population      (population-weighted mean)
#   gva  : gva_m (£m, 2023), jobs (BRES 2023 total employment), pop (Census 2021), n (1 per MSOA)
#   emp  : BRES latest-year employment by SIC 2007 broad industrial group (18), denom = their sum
# Output: pipeline/intermediate/values_extra.rds (long: code, dataset, key, value)
#         pipeline/intermediate/extra_meta.rds   (labels / years read from the sources)
source("pipeline/00_setup.R")

lookup <- readRDS(file.path(int_dir, "msoa_lookup.rds"))     # code, ons_name, ...
vals <- list()

# 1. Census 2021 usual residents by LSOA 2021 (+ LSOA -> MSOA from the names) ----------
# Anonymous Nomis requests are capped at 25,000 rows, so fetch LSOAs region by region.
lsoa <- bind_rows(lapply(NOMIS_REGIONS, function(r) {
  url <- paste0(SRC$nomis, NOMIS_TS001, ".data.csv?date=latest&geography=", r, "TYPE151",
                "&c2021_restype_3=0&measures=20100&select=geography_code,geography_name,obs_value")
  nomis_csv(url, file.path(raw_dir, sprintf("nomis_ts001_lsoa_%s.csv", r)))
}))
names(lsoa) <- c("lsoa21", "lsoa_name", "pop")
stopifnot(nrow(lsoa) == 35672, !anyDuplicated(lsoa$lsoa21), !anyNA(lsoa$pop))
# LSOAs nest in MSOAs and are named after them: "Hartlepool 001A" is in "Hartlepool 001"
lsoa$code <- lookup$code[match(sub(".$", "", lsoa$lsoa_name), lookup$ons_name)]
stopifnot(!anyNA(lsoa$code), length(unique(lsoa$code)) == 7264)
msg("LSOA 2021 population:", format(sum(lsoa$pop), big.mark = ","), "in", nrow(lsoa), "LSOAs")
stopifnot(abs(sum(lsoa$pop) - 59597542) < 5000)

# 2. DfT Transport connectivity metric 2025 (LSOA 2021) ---------------------------------
conn_file <- file.path(raw_dir, "connectivity_2025.ods")
cached_download(SRC$connectivity, conn_file)
conn_rds <- file.path(int_dir, "connectivity_lsoa_raw.rds")
if (!file.exists(conn_rds)) {
  msg("Reading connectivity ODS, LSOA sheet (about a minute)...")
  saveRDS(readODS::read_ods(conn_file, sheet = "LSOA", col_names = FALSE), conn_rds)
}
cr <- as.data.frame(readRDS(conn_rds))
hdr <- unlist(cr[3, ])
CONN_COLS <- c(overall = "Overall", walk = "Overall (walking)", cycle = "Overall (cycling)",
               pt = "Overall (public transport)", car = "Overall (driving)")
stopifnot(hdr[1] == "LSOA21CD", all(CONN_COLS %in% hdr))
conn <- data.frame(lsoa21 = cr[-(1:3), 1])
for (k in names(CONN_COLS)) conn[[k]] <- suppressWarnings(as.numeric(cr[-(1:3), match(CONN_COLS[[k]], hdr)]))
stopifnot(nrow(conn) == 35672, setequal(conn$lsoa21, lsoa$lsoa21))
na_n <- colSums(is.na(conn[names(CONN_COLS)]))
msg("Connectivity LSOAs with missing scores:", paste(names(na_n), na_n, sep = "=", collapse = ", "))
stopifnot(all(na_n == 0), all(as.matrix(conn[names(CONN_COLS)]) >= 0),
          all(as.matrix(conn[names(CONN_COLS)]) <= 100))
conn_msoa <- conn |> inner_join(lsoa, by = "lsoa21") |> group_by(code) |>
  summarise(denom = sum(pop), across(all_of(names(CONN_COLS)), \(x) sum(x * pop)), .groups = "drop")
stopifnot(nrow(conn_msoa) == 7264)
vals$conn <- conn_msoa |> pivot_longer(-code, names_to = "key") |> mutate(dataset = "conn")
msg("E&W population-weighted overall connectivity:",
    round(sum(conn_msoa$overall) / sum(conn_msoa$denom), 1))

# 3. Small area GVA (LSOA 2011) -> LSOA 2021 -> MSOA 2021 ----------------------------------
gva_file <- file.path(raw_dir, "gva_small_area_1998_2023.xlsx")
cached_download(SRC$gva, gva_file)
read_gva <- function(sheet) {
  x <- readxl::read_excel(gva_file, sheet = sheet, skip = 1, col_types = "text")
  stopifnot(names(x)[1] == "LSOA code", GVA_YEAR %in% names(x))
  data.frame(lsoa11 = x[["LSOA code"]], gva = as.numeric(x[[GVA_YEAR]]))
}
gva <- bind_rows(read_gva("Table 1"), read_gva("Table 2")) |> filter(grepl("^[EW]01", lsoa11))
stopifnot(nrow(gva) == 34753, !anyNA(gva$gva), !anyDuplicated(gva$lsoa11))
msg("GVA", GVA_YEAR, "E&W total (LSOA 2011): £", format(round(sum(gva$gva)), big.mark = ","), "m")

# Exact LSOA 2011 -> 2021 lookup (ArcGIS table, paged)
lu_file <- file.path(int_dir, "lsoa11_lsoa21_lookup.rds")
if (!file.exists(lu_file)) {
  n <- request(SRC$lsoa11_21) |> req_url_query(where = "1=1", returnCountOnly = "true", f = "json") |>
    req_perform() |> resp_body_json()
  parts <- lapply(seq(0, n$count - 1, by = 1000), function(o) {
    dest <- file.path(raw_dir, sprintf("lsoa11_lsoa21_%05d.json", o))
    if (!file.exists(dest) || file.size(dest) == 0)
      request(SRC$lsoa11_21) |>
        req_url_query(where = "1=1", outFields = "LSOA11CD,LSOA21CD,CHGIND", returnGeometry = "false",
                      orderByFields = "LSOA11CD,LSOA21CD", resultOffset = o, resultRecordCount = 1000, f = "json") |>
        req_retry(max_tries = 4) |> req_perform(path = dest)
    j <- fromJSON(dest)
    j$features$attributes
  })
  lu <- bind_rows(parts)
  stopifnot(nrow(lu) == n$count, !anyDuplicated(lu[c("LSOA11CD", "LSOA21CD")]))
  saveRDS(lu, lu_file)
}
lu <- readRDS(lu_file)
msg("LSOA 2011 -> 2021 links:", nrow(lu), "; change types:",
    paste(names(table(lu$CHGIND)), table(lu$CHGIND), sep = "=", collapse = ", "))
stopifnot(all(gva$lsoa11 %in% lu$LSOA11CD), all(lu$LSOA21CD %in% lsoa$lsoa21))

# Split each LSOA 2011 value across its linked 2021 LSOAs in proportion to their 2021
# population. Unchanged (U) and merged (M) LSOAs have a single link, so weight = 1.
weights <- lu |> transmute(lsoa11 = LSOA11CD, lsoa21 = LSOA21CD) |>
  left_join(lsoa |> select(lsoa21, pop, code), by = "lsoa21") |>
  group_by(lsoa11) |> mutate(w = pop / sum(pop)) |> ungroup()
stopifnot(!anyNA(weights$w))
to_msoa <- function(d, value_col) {
  d |> inner_join(weights, by = "lsoa11") |>
    group_by(code) |> summarise(value = sum(.data[[value_col]] * w), .groups = "drop")
}
gva_msoa <- to_msoa(gva, "gva")
stopifnot(nrow(gva_msoa) == 7264, abs(sum(gva_msoa$value) - sum(gva$gva)) < 1, all(gva_msoa$value >= 0))

# 4. BRES open access (MSOA 2021 directly) ---------------------------------------------------
bres_url <- function(industry, year) paste0(SRC$nomis, NOMIS_BRES, ".data.csv?date=", year,
  "&geography=TYPE152&industry=", industry, "&employment_status=4&measure=1&measures=20100",
  "&select=date_name,geography_code,industry,industry_name,obs_value")
probe <- nomis_csv(paste0(SRC$nomis, NOMIS_BRES, ".data.csv?date=latest&geography=2092957703",
                          "&industry=", BRES_TOTAL, "&employment_status=4&measure=1&measures=20100",
                          "&select=date_name,obs_value"),
                   file.path(raw_dir, "nomis_bres_latest_probe.csv"))
BRES_YEAR <- probe$DATE_NAME[1]
msg("BRES latest year:", BRES_YEAR)
bres_get <- function(industry, year) {
  d <- nomis_csv(bres_url(industry, year), file.path(raw_dir, sprintf("nomis_bres_%s_%s.csv", year, industry)))
  stopifnot(nrow(d) == 7264, !anyDuplicated(d$GEOGRAPHY_CODE), all(d$GEOGRAPHY_CODE %in% lookup$code))
  d$OBS_VALUE[is.na(d$OBS_VALUE)] <- 0
  d
}
jobs <- bres_get(BRES_TOTAL, GVA_YEAR)          # total employment, same year as GVA
msg("BRES", GVA_YEAR, "E&W total employment:", format(sum(jobs$OBS_VALUE), big.mark = ","))

idx <- match(lookup$code, gva_msoa$code)
vals$gva <- bind_rows(
  data.frame(code = gva_msoa$code, key = "gva_m", value = gva_msoa$value),
  data.frame(code = jobs$GEOGRAPHY_CODE, key = "jobs", value = jobs$OBS_VALUE),
  lsoa |> group_by(code) |> summarise(value = sum(pop), .groups = "drop") |> mutate(key = "pop"),
  data.frame(code = lookup$code, key = "n", value = 1)
) |> mutate(dataset = "gva")

broad <- bind_rows(lapply(BRES_BROAD, bres_get, year = BRES_YEAR))
EMP_KEYS <- c("agri", "mining", "manuf", "constr", "motor", "wholesale", "retail", "transport",
              "accom", "info", "finance", "property", "prof", "admin", "public", "educ", "health", "arts")
broad$key <- EMP_KEYS[match(as.integer(broad$INDUSTRY), BRES_BROAD)]
emp_labels <- broad |> distinct(key, label = sub("^[0-9]+ : ", "", INDUSTRY_NAME))
emp_labels <- emp_labels[match(EMP_KEYS, emp_labels$key), ]
stopifnot(nrow(emp_labels) == 18, !anyNA(emp_labels$label))
emp <- broad |> select(code = GEOGRAPHY_CODE, key, value = OBS_VALUE)
# Denominator = sum of the 18 groups (published totals are rounded separately)
emp_tot <- emp |> group_by(code) |> summarise(value = sum(value), .groups = "drop") |> mutate(key = "denom")
pub_tot <- bres_get(BRES_TOTAL, BRES_YEAR)
diff <- emp_tot$value - pub_tot$OBS_VALUE[match(emp_tot$code, pub_tot$GEOGRAPHY_CODE)]
msg("BRES", BRES_YEAR, ": sum of broad groups vs published total, median abs diff", median(abs(diff)),
    "; E&W", format(sum(emp_tot$value), big.mark = ","), "vs", format(sum(pub_tot$OBS_VALUE), big.mark = ","))
stopifnot(abs(sum(emp_tot$value) / sum(pub_tot$OBS_VALUE) - 1) < 0.01)
vals$emp <- bind_rows(emp, emp_tot) |> mutate(dataset = "emp")

values_extra <- bind_rows(vals) |> select(code, dataset, key, value)
saveRDS(values_extra, file.path(int_dir, "values_extra.rds"))
saveRDS(list(bres_year = BRES_YEAR, gva_year = GVA_YEAR, emp_labels = emp_labels),
        file.path(int_dir, "extra_meta.rds"))
msg("E&W GVA per job: £", round(1e6 * sum(gva_msoa$value) / sum(jobs$OBS_VALUE)),
    "; per resident: £", round(1e6 * sum(gva_msoa$value) / sum(lsoa$pop)))
msg("02b done")
