# Measuring the first displayed slice

Run from the Client checkout with its JavaScript dependencies and Playwright Chromium installed. Use the Server's Python environment. The script creates a synthetic 65-slice CT and serves the production build over loopback. Each output directory must be new.

## Recovery only

```sh
export DICOM_VISION_E2E_SERVER_ROOT=/path/to/DicomVisionServer
python="$DICOM_VISION_E2E_SERVER_ROOT/.venv/bin/python"
work="$(mktemp -d)"
"$python" -IB scripts/web-viewer/run.py "$work/recovery" --rounds 0 --steps 0 --checks
"$python" -IB scripts/web-viewer/report.py "$work/recovery"
```

The 24 scenarios include separate checks for two first-frame paths. Both use the current Server.

* When a connection advertises `conditional-first-frame-v1`, the Client sizes the view over HTTP. After an unconfirmed subscription, `renderIfUnbound` lets the Server render only if the pane still needs a frame. The four `conditional-*` scenarios keep this announcement and distinguish a conditional request from an ordinary render. One test withholds both confirmations and delays delivery of a frame already on the wire.
* To exercise socket sizing, five cases hide only that capability from the page's initial greeting. The actual HTTP response remains unchanged. In `sizing-lost` the harness must really drop a socket size event. The Client can still discover conditional binding through the subsequent HTTP response.

A discarded frame is different from a discarded confirmation. In `first-frame-lost` the browser receives the original bytes, the harness prevents the page from using them, and a single recovery render must deliver identical pixels. The fault cases check the rendered layer, slider and cursor before and after moving from layer 32 to 33. Inspect `checks.jsonl` and the matching screenshots. A failed recovery check makes the run fail even if all timings look good.

## Paired timing

Use an existing reference web build from Client `025b8d2` and an independent Server checkout at `0921ead`. The reference Server uses an earlier Isotome interface. Sync its own `.venv` with the same Python version as the candidate. The optional `--reference-venv` flag loads that environment's installed packages only in the reference worker. With the flag omitted, both workers share the candidate's Python dependencies.

```sh
reference=/path/to/reference/dist-web
server=/path/to/reference/DicomVisionServer
"$python" -IB scripts/web-viewer/run.py "$work/paired" --rounds 30 --steps 5 --checks \
  --reference "$reference" --reference-server "$server" --reference-venv
"$python" -IB scripts/web-viewer/run.py "$work/phone" --mobile-only --rounds 70 \
  --reference "$reference" --reference-server "$server" --reference-venv
"$python" -IB scripts/web-viewer/report.py "$work/paired" --verify
"$python" -IB scripts/web-viewer/report.py "$work/phone" --verify
```

Check both production build hashes, service revisions, browser versions and the reference environment setting in `environment.json`. Keep phone emulation and desktop results separate. Link throttling starts after opening, so the burst measurements describe navigation on a loaded study. They exclude uploading the study and downloading the web application.
