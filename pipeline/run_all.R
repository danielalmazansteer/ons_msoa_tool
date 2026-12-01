# Run the full data pipeline from the project root:
#   Rscript pipeline/run_all.R
# Downloads are cached in pipeline/raw/ (delete files there to refresh).
# Requires: R packages in 00_setup.R, and `npm install` run once in pipeline/ (mapshaper CLI).
for (s in c("01_fetch_boundaries.R", "02_fetch_data.R",
           "02b_fetch_access_economy.R", "03_build.R")) {
  cat("\n==== ", s, " ====\n")
  source(file.path("pipeline", s), local = new.env())
}
