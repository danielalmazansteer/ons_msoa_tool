# Shared setup for the MSOA explorer data pipeline ---------------------------
# Run the whole pipeline with:  Rscript pipeline/run_all.R   (from the project root)

required <- c("sf", "dplyr", "tidyr", "readr", "jsonlite", "httr2",
              "rmapshaper", "readODS", "readxl")
missing <- required[!vapply(required, requireNamespace, logical(1), quietly = TRUE)]
if (length(missing)) stop("Install missing packages first: ", paste(missing, collapse = ", "))

suppressPackageStartupMessages({
  library(sf); library(dplyr); library(tidyr); library(readr)
  library(jsonlite); library(httr2)
})
sf_use_s2(FALSE)   # planar ops in British National Grid

# Paths (relative to project root) -------------------------------------------
root     <- normalizePath(".", winslash = "/")
raw_dir  <- file.path(root, "pipeline", "raw")
int_dir  <- file.path(root, "pipeline", "intermediate")
out_dir  <- file.path(root, "web", "data")
for (d in c(raw_dir, int_dir, out_dir)) dir.create(d, showWarnings = FALSE, recursive = TRUE)

# Sources ---------------------------------------------------------------------
ARCGIS <- "https://services1.arcgis.com/ESMARspQHYMw9BZ9/ArcGIS/rest/services"
SRC <- list(
  msoa_bfe   = paste0(ARCGIS, "/MSOA_2021_EW_BFE_V8_RUC/FeatureServer/3/query"),   # MSOA 2021 full extent + RUC 2021
  msoa_lad   = paste0(ARCGIS, "/MSOA21_LAD23_EW_LU/FeatureServer/0/query"),          # MSOA21 -> LAD23 lookup
  lad_bgc    = paste0(ARCGIS, "/Local_Authority_Districts_December_2023_Boundaries_UK_BGC/FeatureServer/0/query"),
  hcl_names  = "https://houseofcommonslibrary.github.io/msoanames/MSOA-Names-Latest2.csv",
  nomis      = "https://www.nomisweb.co.uk/api/v01/dataset/",
  landuse    = "https://assets.publishing.service.gov.uk/media/6356f96ce90e0777a7af42af/Live_Tables_-_Land_Use_Stock_2022_-_LSOA.ods",
  # DfT Transport connectivity metric 2025 (OA / LSOA 2021, England and Wales)
  connectivity = "https://assets.publishing.service.gov.uk/media/68c966fc07d9e92bc5517b80/connectivity_metrics_2025.ods",
  # ONS UK small area GVA estimates 1998 to 2023 (LSOA 2011, current prices, £m)
  gva        = "https://www.ons.gov.uk/file?uri=/economy/grossvalueaddedgva/datasets/uksmallareagvaestimates/1998to2023/uksmallareagvaestimates1998to2023.xlsx",
  # LSOA 2011 -> LSOA 2021 exact lookup with change indicator (U/S/M/X)
  lsoa11_21  = paste0(ARCGIS, "/LSOA11_LSOA21_LAD22_EW_LU_v5/FeatureServer/0/query")
)
GVA_YEAR <- "2023"

# Nomis: Census 2021 TS001 (usual residents) for LSOA populations; BRES open access
NOMIS_TS001 <- "NM_2021_1"
NOMIS_BRES  <- "NM_189_1"
BRES_BROAD  <- 163577857:163577874          # SIC 2007 broad industrial groups (18)
BRES_TOTAL  <- 37748736
# Nomis geography ids for the 9 English regions and Wales (used to page LSOA requests)
NOMIS_REGIONS <- c(2013265921:2013265929, 2092957700)

# Census 2021 tables on Nomis (MSOA 2021 = geography TYPE152)
NOMIS_TABLES <- list(
  TS007A = list(id = "NM_2020_1", dim = "c2021_age_19"),
  TS004  = list(id = "NM_2024_1", dim = "c2021_cob_12"),
  TS066  = list(id = "NM_2083_1", dim = "c2021_eastat_20"),
  TS067  = list(id = "NM_2084_1", dim = "c2021_hiqual_8"),
  TS011  = list(id = "NM_2031_1", dim = "c2021_dep_6"),
  TS006  = list(id = "NM_2026_1", dim = "cell")
)

# Helpers ---------------------------------------------------------------------
msg <- function(...) cat(format(Sys.time(), "%H:%M:%S"), "-", ..., "\n")

# Download once and cache in raw/
cached_download <- function(url, dest, timeout = 600) {
  if (file.exists(dest) && file.size(dest) > 0) return(invisible(dest))
  msg("Downloading", basename(dest))
  request(url) |>
    req_user_agent("msoa-explorer-pipeline") |>
    req_timeout(timeout) |>
    req_retry(max_tries = 4) |>
    req_perform(path = dest)
  invisible(dest)
}

# Page through an ArcGIS FeatureServer layer as GeoJSON (cached per page)
arcgis_fetch <- function(query_url, stem, page = 200, out_fields = "*",
                         geometry = TRUE, extra = list()) {
  n <- request(query_url) |>
    req_url_query(where = "1=1", returnCountOnly = "true", f = "json") |>
    req_perform() |> resp_body_json()
  n <- n$count
  msg(stem, ":", n, "features")
  offsets <- seq(0, n - 1, by = page)
  parts <- lapply(offsets, function(o) {
    dest <- file.path(raw_dir, sprintf("%s_%05d.geojson", stem, o))
    if (!file.exists(dest) || file.size(dest) == 0) {
      q <- c(list(where = "1=1", outFields = out_fields, outSR = 4326,
                  geometryPrecision = 6, resultOffset = o, resultRecordCount = page,
                  orderByFields = "FID", returnGeometry = tolower(geometry), f = "geojson"), extra)
      request(query_url) |> req_url_query(!!!q) |>
        req_timeout(600) |> req_retry(max_tries = 4) |> req_perform(path = dest)
    }
    st_read(dest, quiet = TRUE)
  })
  out <- do.call(rbind, parts)
  stopifnot(nrow(out) == n)
  out
}

# Nomis bulk CSV, counts only (measures=20100), all MSOAs
nomis_fetch <- function(table) {
  # Anonymous Nomis requests return at most 25,000 rows (and recordoffset paging is
  # unreliable for large tables), so request one category at a time (7,264 rows each).
  t <- NOMIS_TABLES[[table]]
  base <- paste0(SRC$nomis, t$id, ".data.csv?date=latest&geography=TYPE152&measures=20100",
                 "&select=geography_code,", t$dim, ",", t$dim, "_name,obs_value")
  read_n <- function(f) read_csv(f, show_col_types = FALSE,
                                 col_types = cols(.default = col_character(), OBS_VALUE = col_double()))
  probe <- file.path(raw_dir, sprintf("nomis_%s_cats.csv", table))
  cached_download(paste0(base, "&recordlimit=60"), probe)
  cats <- unique(read_n(probe)[[2]])
  parts <- lapply(cats, function(cc) {
    dest <- file.path(raw_dir, sprintf("nomis_%s_cat%s.csv", table, cc))
    cached_download(paste0(base, "&", t$dim, "=", cc), dest)
    read_n(dest)
  })
  d <- bind_rows(parts)
  names(d) <- c("code", "cat", "cat_name", "value")
  stopifnot(!anyDuplicated(d[c("code", "cat")]), length(unique(d$code)) == 7264,
            nrow(d) == 7264 * length(cats))
  d
}

# Read a (cached) Nomis CSV request with numeric OBS_VALUE
nomis_csv <- function(url, dest) {
  cached_download(url, dest)
  read_csv(dest, show_col_types = FALSE,
           col_types = cols(.default = col_character(), OBS_VALUE = col_double()))
}
