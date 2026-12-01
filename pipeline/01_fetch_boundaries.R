# 01 Boundaries, lookups and names -------------------------------------------
# Output: pipeline/intermediate/msoa_geom.rds, lad_geom.rds, msoa_lookup.rds
source("pipeline/00_setup.R")

# MSOA 2021 full-extent boundaries with RUC 2021 (7,264 features) --------------
msoa <- arcgis_fetch(SRC$msoa_bfe, "msoa_bfe",
                     out_fields = "FID,MSOA21CD,MSOA21NM,RUC21CD,RUC21NM")
msoa <- msoa |>
  select(code = MSOA21CD, ons_name = MSOA21NM, ruc = RUC21CD, ruc_name = RUC21NM) |>
  st_transform(27700) |> st_make_valid()
stopifnot(nrow(msoa) == 7264, !anyDuplicated(msoa$code))

# LAD Dec 2023 BGC (clipped to coastline, generalised), England & Wales only ----
lad <- arcgis_fetch(SRC$lad_bgc, "lad23_bgc", page = 400,
                    out_fields = "FID,LAD23CD,LAD23NM")
lad <- lad |>
  filter(substr(LAD23CD, 1, 1) %in% c("E", "W")) |>
  select(lad_code = LAD23CD, lad_name = LAD23NM) |>
  st_transform(27700) |> st_make_valid()
msg("LADs (E&W):", nrow(lad))

# MSOA -> LAD 2023 lookup -------------------------------------------------------
# Page until the server stops reporting exceededTransferLimit (page size is server-capped)
lk_parts <- list(); o <- 0
repeat {
  f <- file.path(raw_dir, sprintf("msoa21_lad23_lookup_%05d.json", o))
  cached_download(paste0(SRC$msoa_lad,
    "?where=1%3D1&outFields=MSOA21CD,LAD23CD,LAD23NM&returnGeometry=false",
    "&orderByFields=MSOA21CD&resultOffset=", o, "&f=json"), f)
  j <- fromJSON(f)
  lk_parts[[length(lk_parts) + 1]] <- j$features$attributes
  if (!isTRUE(j$exceededTransferLimit)) break
  o <- o + nrow(j$features$attributes)
}
lk <- bind_rows(lk_parts) |>
  distinct(code = MSOA21CD, lad_code = LAD23CD, lad_name = LAD23NM)
stopifnot(nrow(lk) == 7264)

# House of Commons Library MSOA names (Open Parliament Licence) -----------------
hcl_file <- file.path(raw_dir, "hcl_msoa_names.csv")
cached_download(SRC$hcl_names, hcl_file)
hcl <- read_csv(hcl_file, show_col_types = FALSE) |>
  select(code = msoa21cd, hcl_name = msoa21hclnm)

lookup <- st_drop_geometry(msoa) |>
  left_join(lk, by = "code") |>
  left_join(hcl, by = "code")
stopifnot(!anyNA(lookup$lad_code))
msg("Missing HCL names:", sum(is.na(lookup$hcl_name)))

saveRDS(msoa,   file.path(int_dir, "msoa_geom.rds"))
saveRDS(lad,    file.path(int_dir, "lad_geom.rds"))
saveRDS(lookup, file.path(int_dir, "msoa_lookup.rds"))
msg("01 done")
