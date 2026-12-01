# 02 Census 2021 tables (Nomis) + Land use 2022 (England) ---------------------
# All values are COUNTS (people / households / hectares) so groups can be summed.
# Output: pipeline/intermediate/values.rds  (long: code, dataset, key, value)
#         pipeline/intermediate/density.rds (code, pop, density, area_km2)
source("pipeline/00_setup.R")

# Collapse a Nomis table into categories. `map` = named list: key -> cat codes
# (numeric codes summed). "denom" is the table total (cat 0).
collapse_table <- function(d, dataset, map) {
  d <- d |> mutate(cat = as.integer(cat))
  out <- lapply(names(map), function(k) {
    d |> filter(cat %in% map[[k]]) |>
      group_by(code) |> summarise(value = sum(value), .groups = "drop") |>
      mutate(dataset = dataset, key = k)
  })
  bind_rows(out)
}
check_sums <- function(v, ds) {
  chk <- v |> filter(dataset == ds) |> group_by(code) |>
    summarise(tot = sum(value[key == "denom"]),
              parts = sum(value[key != "denom" & !startsWith(key, "x_")]))
  bad <- sum(abs(chk$tot - chk$parts) > 0.5)
  msg(ds, ": categories sum to total for", nrow(chk) - bad, "of", nrow(chk), "MSOAs")
  if (bad > 0) warning(ds, ": ", bad, " MSOAs where categories don't sum to the total")
}

vals <- list()

# Age (TS007A): five-year bands 1..18 ----------------------------------------
age <- nomis_fetch("TS007A")
vals$age <- collapse_table(age, "age", list(
  denom = 0, a0_14 = 1:3, a15_24 = 4:5, a25_44 = 6:9, a45_64 = 10:13, a65p = 14:18))

# Country of birth (TS004) ---------------------------------------------------
cob <- nomis_fetch("TS004") |> mutate(cat = as.integer(cat))
cob_w <- cob |> select(code, cat, value) |>
  pivot_wider(names_from = cat, values_from = value, names_prefix = "c")
vals$cob <- cob_w |>
  transmute(code, denom = c0, uk = c1, europe = c1001 - c1, row = c0 - c1001) |>
  pivot_longer(-code, names_to = "key") |> mutate(dataset = "cob")

# Economic activity (TS066), residents 16+ ------------------------------------
eco <- nomis_fetch("TS066") |> mutate(cat = as.integer(cat))
eco_w <- eco |> select(code, cat, value) |>
  pivot_wider(names_from = cat, values_from = value, names_prefix = "c")
vals$eco <- eco_w |>
  transmute(code, denom = c0,
            employed = c1002 + c1007,          # in employment (incl. students in work)
            unemployed = c7 + c14,
            retired = c15,
            student = c16,                     # economically inactive students
            other_inactive = c1011 - c15 - c16) |>
  pivot_longer(-code, names_to = "key") |> mutate(dataset = "eco")

# Highest qualification (TS067), residents 16+ -------------------------------
qual <- nomis_fetch("TS067")
vals$qual <- collapse_table(qual, "qual", list(
  denom = 0, none = 1, l1_2 = 2:3, appr = 4, l3 = 5, l4p = 6, other = 7))

# Household deprivation dimensions (TS011) ------------------------------------
dep <- nomis_fetch("TS011")
vals$dep <- collapse_table(dep, "dep", list(
  denom = 0, d0 = 1, d1 = 2, d2 = 3, d3p = 4:5))

# Population density (TS006): area = population / density ----------------------
dens <- nomis_fetch("TS006") |> select(code, density = value)
pop  <- vals$age |> filter(key == "denom") |> select(code, pop = value)
density <- pop |> inner_join(dens, by = "code") |>
  mutate(area_km2 = pop / density)
stopifnot(nrow(density) == 7264, all(is.finite(density$area_km2)))

# Land use 2022 (England only), hectares by LSOA 2021 -> MSOA 2021 -------------
lu_file <- file.path(raw_dir, "landuse_lsoa.ods")
cached_download(SRC$landuse, lu_file)
lu_rds <- file.path(int_dir, "landuse_p404b.rds")
if (!file.exists(lu_rds)) {
  msg("Reading land use ODS (slow)...")
  lu_raw <- suppressMessages(readODS::read_ods(lu_file, sheet = "P404b", col_names = FALSE))
  saveRDS(lu_raw, lu_rds)
}
lu_raw <- as.data.frame(readRDS(lu_rds))
# Header check: column positions verified against Table P405b layout (2022 release)
hdr <- lu_raw[6, ]
stopifnot(hdr[[3]] == "MSOA code", hdr[[20]] == "Total", hdr[[19]] == "Residential",
          hdr[[49]] == "Total", lu_raw[4, 49] == "Grand Total",
          lu_raw[5, 14] == "Industry and commerce", hdr[[14]] == "Total")
num <- function(i) suppressWarnings(as.numeric(lu_raw[[i]]))
lu <- data.frame(lsoa = lu_raw[[1]], code = lu_raw[[3]],
                 residential = num(20),   # residential buildings incl. communal
                 industry_commerce = num(14),  # industry, offices, retail, storage & warehousing
                 developed   = num(31),   # all developed use
                 agriculture = num(35),
                 forest_open_water = num(40),
                 outdoor_rec = num(41),
                 gardens     = num(42),
                 undeveloped = num(43),
                 nondev      = num(45),
                 vacant      = num(47),
                 total       = num(49)) |>
  filter(grepl("^E01", lsoa))
stopifnot(nrow(lu) == 33755)
lu_msoa <- lu |> select(-lsoa) |> group_by(code) |>
  summarise(across(everything(), \(x) sum(x, na.rm = TRUE)), .groups = "drop")
# Categories shown in the tool. Residential includes gardens (which DLUHC classes as
# non-developed); x_gardens is kept as an extra column so "developed land" can still be
# calculated on the official definition. Keys starting "x_" are not categories.
vals$land <- lu_msoa |>
  transmute(code, denom = total,
            # other_developed first: it must use residential buildings only (before gardens are added)
            other_developed = developed - residential - industry_commerce,
            residential = residential + gardens,
            industry_commerce,
            agriculture,
            forest_open_water,
            other_open = outdoor_rec + undeveloped + vacant,
            x_gardens = gardens) |>
  pivot_longer(-code, names_to = "key") |> mutate(dataset = "land")
msg("Land use MSOAs (England):", nrow(lu_msoa))

values <- bind_rows(vals) |> select(code, dataset, key, value)
for (ds in unique(values$dataset)) check_sums(values, ds)

saveRDS(values,  file.path(int_dir, "values.rds"))
saveRDS(density, file.path(int_dir, "density.rds"))
msg("02 done")
