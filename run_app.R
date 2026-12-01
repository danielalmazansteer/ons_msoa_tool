# Serve the MSOA Explorer locally and open it in the browser.
# Run from the project root:  Rscript run_app.R   (or source it in RStudio)
# Stop with Ctrl+C (Rscript) or servr::daemon_stop() (interactive session).
if (!requireNamespace("servr", quietly = TRUE)) install.packages("servr")
port <- 8080
url <- sprintf("http://localhost:%d", port)
if (interactive()) {
  servr::httd("web", port = port, browser = TRUE, daemon = TRUE)
  message("MSOA Explorer running at ", url, " (stop with servr::daemon_stop())")
} else {
  message("MSOA Explorer running at ", url, " - press Ctrl+C to stop")
  utils::browseURL(url)
  servr::httd("web", port = port, browser = FALSE, daemon = FALSE)
}
