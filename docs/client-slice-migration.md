# Client slice rendering

## Desktop and Web in the 3.6.1 candidate

Use the matching Server and Client. The mobile Web route is `/m`. See the
[deployment guide](../deploy/README.md) and [upgrade notes](../release-notes/v3.6.1.md).

| Reader action | Where the work happens |
| --- | --- |
| Open a supported CT or MR stack | The server decodes and calibrates the requested slice. The viewer displays the numeric plane and can reuse cached slices. |
| Adjust a cached image | WebGL2 or Canvas displays the current samples with the requested window or palette. Display state can still synchronize with the server. |
| Select a different MPR plane, PET unit or registration | The server prepares the requested geometry and values. Wait for the matching planes before measuring, segmenting or saving. |
| Rotate a 3D volume | The server renders with VTK. Inspect the final image after the gesture ends. |

A slab request is complete for a plane when its applied values and presented
pixels agree. Acknowledgement of the operation alone does not unlock
measurements or export. Waiting for a missing reference should not replace
a visible plane mid-drag. To exercise both rendering paths, run
`e2e/mpr-threshold-measurements.spec.ts` with client slices on and off.

When a bookmark is added or reopened, the server checks the current registration.
A frame still in transit cannot replace the last painted source. The browser keeps
unversioned bookmarks but never applies their numbers to a reloaded series. For
montage, the proxy must preserve the source version on the window response and
both version and slice index on tiles and corner metadata. See the deployment
guide for the header names and upgrade order.

The default build uses `Hybrid-Plane` for supported numeric viewports.
Set `VITE_CLIENT_SLICE_RENDERING=0` at build time for a remote-image deployment.
This setting changes presentation. Configure access on the server and at the
deployment boundary if a client must not receive source data or numeric pixels.
Rebuilding the front end alone cannot enforce that restriction.

On Web, the initial page loads the shared theme and the two app shell
components. Dialog controls, including the PACS date picker, load when needed.
Run `node scripts/check-web-mobile-entry.mjs` to check the production import
graph. The first PACS open may have to fetch more code on a cold connection.
The Electron build keeps its existing grouping.

After reconnecting, the client compares workspace generations only for the
same workspace on the same server. A changed generation invalidates the
series list and old views. A missing single view does not invalidate other
series. Older servers without these signals require a manual reload after
a restart. Keep an independent copy of any unsaved work before upgrading.

`Hybrid-Volume` and `Pure Client` have experimental providers and unit tests.
Opening a study in the normal viewer does not activate these providers.
The table describes the browser and Electron. Check the native iOS build separately.

## Historical migration record

The following notes document the original 3.3.0 prerelease and its test
environment. Read their remaining work and baseline results in that context.

## Isolated Baseline

- Paired Client/Server branch: `feature/client-slice-rendering`.
- Client main baseline: `7d1608b`, Server: `11c6752`, baseline version 3.2.5.
- iOS branch: `feature/client-slice-rendering`, baseline `2a72db4` plus the
  original directory's existing uncommitted files. Those inherited changes are
  not changes authored by this migration.
- Main Client/Server and the original iOS directory remain unmodified.
- Voxenra and web-dicom-viewer were used as read-only references.

## Implemented

1. Numeric `slice-v1` HTTP and Socket transport alongside legacy image/video
   transport. Backend sampling supports Stack, MPR, PET and four fusion roles.
   Samples are modality values before windowing; Float32 LE for scalar data,
   uint8 RGB for color. Pixel padding/nonfinite values become NaN. Float32
   conversion happens before resampling, preserving fractional samples.
2. Pixel-center-to-original-patient LPS affine and inverse, including model
   rotation. Missing physical geometry remains null. PET metadata provides
   source-relative unit conversions; fusion sends independent CT/PET planes.
3. Shared WebGL2 renderer with manual float interpolation, existing LUTs,
   MONOCHROME1 inversion and intensity-dependent fusion alpha. Canvas2D uses
   the same numeric rules. All numeric viewports share one GPU context.
4. Pre-release desktop/Electron renderer and shared mobile Web canvas. Windowing,
   pan/zoom, in-plane transforms, pseudocolor and hover run locally. Viewport
   resizes after the first numeric frame do not request backend resampling.
   PET/fusion local controls are connected, but full business acceptance is
   still pending.
5. Stack/PET absolute HTTP navigation: one running request plus one replaceable
   pending request, stale filtering, shared 128 MiB desktop / 64 MiB mobile
   pixel LRU. Returning to a cached slice does not transfer pixels again.
   Display state is preserved when a new slice arrives.
6. MPR canonical segmentation guides/contours and local plane projection.
   Patient-coordinate edits carry `expectedMprRevision`; stale segmentation
   edits return 409. Crosshair display and translation use patient coordinates.
   Numeric MPR batches install all planes before notifying renderers. Legacy
   `mpr_state_update` cannot overwrite a mounted numeric frame's geometry.
7. Numeric and legacy Socket binary messages share a per-connection emit lock.
   Numeric navigation avoids the eager WebP render path, including queued
   operations. 3D remains on its existing image/video transport.
8. Native iOS protocol decoder, Double geometry, actor LRU and on-demand
   SwiftUI/MTKView renderer. Metal uses explicit interpolation and disables
   fast math to preserve invalid-sample behavior. These files compile and pass
   isolated tests, but are not connected to the native viewer yet.
9. GUI-audit repairs: selected-unit PET auto/control ranges, zero-based PET
   window dragging (including ranges below 1), local MPR window synchronization,
   cumulative mobile touch-end deltas and local drag scheduling without waiting
   for backend image feedback. CT-only fusion panes do not overwrite PET ranges.
10. Canvas measurement pointer handling, patient-coordinate local records and
    Worker ROI statistics. Basic line and rectangle interactions were exercised
    in real MR. Image-scoped records stay frame-bound; series-scoped records retain
    patient anchors across slices and recompute statistics from the current plane.
    Late Worker results cannot overwrite another plane's statistics. Records are
    persisted locally as vectors, keyed by Study/Series/FoR and sampling geometry.
    Closing a view or clearing the pixel cache does not delete records. Explicit
    measurement delete/reset persists; quota/corrupt-storage failures are reported.
    Source files without stable Study/Series UIDs remain memory-only.
11. PNG/SC export captures the current numeric bitmap and overlays with frame ID,
    source version, Stack index or MPR revision and output dimensions. The server
    validates the sampling identity before export. Stale snapshots are rejected.
12. Metrics-only MPR events can update matching segmentation statistics without
    replacing numeric pixels or geometry. CT `hu` and `absolute` threshold modes
    compare as the same mode when merging statistics.
13. Cold multi-pane mounts match ready surfaces to missing frames before the
    general Stack-like fallback. Compare no longer needs a resize to render.
    Numeric 4D phase changes copy only local display settings to new/cached
    phase views; pixels, geometry and measurement records remain phase-specific.
14. Fusion CT hover/corners retain HU and CT windows. PET reset uses the selected
    target unit's auto range, not the previous unit's range. Fusion pseudocolor
    target selection updates the intended CT/PET layers and shared configuration;
    the overlay's palette, color bar and toolbar selection all describe PET.
15. Numeric fusion registration sends patient-LPS anchor/current/pivot points,
    an interaction ID and the starting fusion revision. Each gesture freezes the
    display inverse and physical basis; server preview replies do not rebase it.
    Stale gestures are rejected. Expanded fusion sampling canvases retain the
    previous physical display scale instead of refitting the CT background.
    This follows Voxenra's physical-geometry/presentation separation; it does not
    replace DicomVision's registration algorithm or change legacy image clients.
16. Stack/PET business requests carry the confirmed frame/data identity, absolute
    index and navigation generation. The server validates and binds that snapshot
    before editing; old Socket redraws cannot undo newer HTTP/cache navigation.
    Editing is blocked while the newly requested Stack/PET frame is unconfirmed.
17. Numeric structured export snapshots local measurements and full-precision
    numeric quantities, validates the sampled frame on the server and never uses
    legacy screen overlays. Source-image SR/GSPS uses subpixel source coordinates
    (pixel centers offset by 0.5); MPR SR uses SCOORD3D and the original patient FoR.
    GSPS preserves grayscale window, inversion, right-angle rotation, flips and
    displayed area. Pseudocolor, arbitrary rotation, derived-image GSPS, projection
    SR and missing-FoR MPR SR are rejected explicitly rather than misrepresented.
    Source-image GSPS includes current text/arrow geometry; SR/GSPS import into
    numeric records and persistent annotation storage remain pending.

## Protocol

HTTP: `POST /api/v1/view/slice` with the existing workspace header. Body:

```json
{"protocol":"slice-v1","viewId":"...","requestId":"...","generation":1,"sliceIndex":0}
```

`sliceIndex` is absolute and zero-based. Repeating the request does not apply a
navigation increment or mutate the registered view index. For MPR, use the
existing sampling operations; an explicit immutable plane request is still a
remaining migration item.

Nonlocal Stack/PET operations additionally carry `numericSliceContext` with
`frameId`, `dataVersion`, `sliceIndex` and `navigationGeneration`. This deliberately
does not turn read-only HTTP slice fetches into shared-state navigation updates.
Numeric fusion gestures use `coordinateSpace: "patient-lps"`, `patientAnchor`,
`patientPoint`, `patientPivot`, `interactionId` and `expectedFusionRevision`.

Response MIME: `application/vnd.dicomvision.slice-v1`. Bytes are a uint32 LE
JSON length, UTF-8 JSON header, then contiguous numeric layer bytes. Offsets
are relative to the binary portion. `frameId` identifies numeric content and
geometry, not window/pan/zoom. `dataVersion` identifies source data. Geometry
matrices are row-major; integer pixel coordinates are sample centers. The
third pixel coordinate is signed normal distance in millimeters.

Socket: server `connected.capabilities` advertises `slice-v1`; clients offer
`sliceProtocol: "slice-v1"` on `bind_view`. Results use `slice_result(header,
binary)` and errors use `slice_error`. Old clients and 3D keep image transport.

## Remaining Before Default Enablement

- Stage 2: initialization independent of legacy canvas size, immutable MPR
  plane requests, full RGB/per-frame rescale fixtures, allocation profiling.
- Stage 4: full 2D measurement/annotation acceptance, ROI orientation/editing after
  arbitrary display rotation, worker scheduling and failure recovery, record
  persistence and SR/GSPS import; full oblique-pointer acceptance, pending MPR
  plane editing gates and complete segmentation edit acceptance. Series-scoped
  ROI tests cover parallel planes, not every oblique-plane editing workflow.
- Stage 5: independent segmentation metric requests, full fusion controls and
  synchronization acceptance, Compare/Layout integration acceptance, numeric
  Montage tiles and client-scheduled 4D playback. A shared renderer alone does
  not complete these entrances.
- Stage 6: connect numeric frames to the existing iOS actor presentation
  pipeline, viewer and gestures; overlay/measurement tools, native fallback,
  simulator workflows and real-device verification. The original dirty iOS
  baseline remains intact.
- Stage 7: structured display snapshots and SR/GSPS export/import, complete
  transformed-overlay export acceptance, cache/version policy across all
  modes, bounded prefetch, disconnect recovery, GPU context-loss tests,
  memory-warning tests and the p95 latency/total-memory acceptance run.
- QA and unmigrated annotation paths still require review: the backend does not
  know local display changes. Business requests now synchronize the confirmed
  Stack/PET index, but this is not the completed local annotation migration.
  PNG/SC use the explicit client snapshot rather than stale display state.

## Verification

- Frontend full Vitest after GUI fixes: 119 files, 1014 tests passed. Typecheck and the
  experimental Web production build passed.
- Physical-interaction repair verification (2026-09-23): frontend 120 files,
  1023 tests passed, including nine focused regressions for gestures, navigation,
  series scope, late Worker responses and fusion canvas expansion. Typecheck
  passed; desktop/mobile Playwright passed six tests with two intentional skips. Backend
  numeric/fusion/socket/segmentation/PET regression suite: 216 tests passed.
- GUI checks for this repair used regular Playwright because the Browser plugin
  was unavailable. A physical CT phantom's series ROI survives scrolling with
  its mean changing from 96.5 to 92.5 HU as expected; a following backend annotation
  reset stays on the confirmed slice. Real PET/CT manual translation and rotation
  after local 90-degree display rotation and 1.40x zoom submit patient coordinates.
  CT landmark screen positions remain within 1e-10 pixels when registration expands
  the sampling canvas; a zero-motion click leaves registration parameters unchanged.
  No uncaught page errors or Socket render errors were recorded. These are interaction
  checks, not validation of the clinical accuracy of the study's registration.
- Backend initial migration suite: 300 passed, including HTTP workspace
  isolation and mixed numeric/legacy binary Socket serialization. The later
  GUI-fix regression run passed 199 tests across numeric sampling, exports,
  PET/fusion, pseudocolor and segmentation, including PNG/SC bitmap fidelity.
  The subsequent multi-view audit passed 305 tests across numeric slices,
  PET quantification/fusion, physical and oblique MPR, Stack fit, segmentation,
  4D series and playback.
- Browser: 6 desktop/mobile tests passed; 2 desktop-only Compare/4D scenarios
  are intentionally skipped in the mobile project. Stack/PET-style local display and
  Stack cache-hit navigation are network checked. MPR planes are nonblank and
  desktop MPR wheel navigation changes numeric frames.
- Desktop browser regressions include delayed cold Compare mounting, linked and
  independent Compare windows, and local 4D window continuity across both newly
  sampled and previously cached phases.
- Those browser tests now also check local physical line creation without
  changing window values, numeric export snapshot submission, all three MPR
  windows, and mobile window/pan/zoom state during dragging and after release.
- Real-image GUI repair checks (2026-09-23): CatPhan CT, 35-slice brain MR,
  104-slice PET and its paired CT. MR exported PNG matches the current canvas
  exactly in the checked central region; CT/PET segmentation metrics populate.
  SUVbw control maximum is 30, kBq/ml is 500 for this PET, and local PET MPR
  window changes keep all lower bounds at zero. One rotated PET corner edit
  changed physical dimensions continuously without the historical collapse.
  This is representative coverage, not acceptance of every angle or dataset.
- Multi-view GUI continuation (2026-09-23): real MR/CT Compare, CT/PET Layout
  drag-and-drop, 10-phase P113 MP1 4D, four-pane PET/CT fusion, MR Montage and CT
  3D rotation were exercised through the UI. Fusion unit/range/alpha/palette
  controls and Layout PET window dragging sent no HTTP or Socket business
  requests. Pixel 7 browser emulation also exercised real fusion CT/PET window,
  pan and zoom touch gestures with unchanged release state and no business
  requests. No uncaught page errors were recorded.
- Voxenra's read-only validation records were used as behavior references for
  independent display state, CT/PET semantics and 4D continuity. This was not a
  fresh same-patient pixel comparison against a running Voxenra instance.
  The PET/CT study reports different frame-of-reference identifiers; its warning
  is retained, and registration accuracy has not been accepted by this audit.
- Montage is still on the legacy image path; its load/window/scroll checks do
  not constitute numeric-rendering acceptance. 4D playback still uses the
  backend phase clock. 3D checks cover visible image output and rotation only.
- Browser pixel comparison: WebGL2 versus Canvas2D, scalar/RGB/fusion,
  nearest/linear, NaN samples, small windows, anisotropic pixels and rotated /
  flipped display. Maximum channel difference is at most 3/255 in these cases.
- iOS dirty baseline builds. Four new numeric XCTest cases passed on iPhone 17
  simulator (iOS 26.5), including runtime Metal shader compilation.
- Existing bundled sample has duplicate slice positions and is rejected for
  MPR by the pre-existing compatibility check. Numeric browser tests therefore
  generate a separate physical CT phantom inside test-results. Source sample
  files and compatibility checks are not changed. Full real-study MPR acceptance
  remains outstanding beyond the representative checks above.
- No production packaging, performance claim, real-device result or complete
  seven-stage acceptance is implied by these tests.

```sh
# Client
npm run test:run
npm run typecheck
VITE_CLIENT_SLICE_RENDERING=1 npx playwright test e2e/numeric-slice.spec.ts

# Paired Server
.venv/bin/python -m pytest tests/test_numeric_slice.py tests/test_pet_quantification.py tests/test_viewer_pet_view.py tests/test_viewer_fusion.py tests/test_mpr_segmentation.py tests/test_mpr_reslice_cursor_core.py tests/test_socket_handlers.py tests/test_view_socket_hub.py -q
```

## Launch

The worktree parent directory contains two self-relative scripts:

- `启动DicomVision-客户端渲染.command`: legacy fallback by default.
- `启动DicomVision-数值切片实验.command`: explicitly enables experimental slices.

Defaults: backend 8500, Web 5180. Override with
`DICOMVISION_SLICE_SERVER_PORT` / `DICOMVISION_SLICE_CLIENT_PORT`.
`DICOMVISION_SLICE_MODE=desktop` starts Electron. Occupied ports are never killed.
`DICOMVISION_LAUNCH_CHECK_ONLY=1` only prints the resolved paired directories.
Runtime logs stay in the worktree parent's `.runtime` directory.
