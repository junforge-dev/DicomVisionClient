<p align="center">
  <img src="src/renderer/src/assets/brand/dicomvision-mark.png" width="72" alt="DicomVision logo">
</p>

# DicomVision

[简体中文](README.md) | [English](README.en.md)

**Hybrid-Rendered DICOM Medical Imaging Workspace for Desktop, Web, and Mobile**

> **Native desktop performance option:** If you primarily read locally on desktop and want native OpenGL rendering plus advanced workflows (including Compare MPR and CT Perfusion), check out the companion Qt 6 workstation **[VoxPlane](https://github.com/junforge-dev/voxplane)**.

DicomVision is a client/server DICOM viewer for medical image review, quantitative analysis, and cross-platform access. Built with Vue 3, TypeScript, and Electron on the frontend and FastAPI, Socket.IO, VTK, and the shared **[Isotome](https://github.com/junforge-dev/isotome)** imaging kernel on the backend, it delivers a unified workflow across Electron desktop apps, browsers, and the native **[iOS app](https://github.com/junforge-dev/DicomVisionIOS)**.

## Ecosystem & Links

- [Download the 3.6.0 prerelease](https://github.com/junforge-dev/DicomVisionClient/releases/tag/v3.6.0) · [Upgrade notes](release-notes/v3.6.0.md) · [Stable 3.2.5](https://github.com/junforge-dev/DicomVisionClient/releases/tag/v3.2.5)
- Use matching Client and Server versions. The 3.6.0 assets include a Windows installer, a standalone Windows server and a static Web build for a [same-origin deployment](deploy/README.md).
- Review, edit and export supported DICOM SEG masks on their source slices. Older measurements with unverifiable sources stay stored but hidden. Back up workspaces and keep the original images.
- The [Web preview](https://dicom.zhaolin.online/) depends on a separate service. The desktop and self-hosted builds work independently of its availability.
- **Repositories:** [DicomVisionClient](https://github.com/junforge-dev/DicomVisionClient) · [DicomVisionServer](https://github.com/junforge-dev/DicomVisionServer) · [DicomVisionIOS](https://github.com/junforge-dev/DicomVisionIOS) · [Isotome Kernel](https://github.com/junforge-dev/isotome) · [VoxPlane Workstation](https://github.com/junforge-dev/voxplane)

## Architecture Highlights

- **Hybrid-Plane Client Numeric Rendering (Default):** Enabled by default since v3.3.0 via WebGL2 / Canvas. The server streams unwindowed numeric slice arrays while 2D, MPR, and PET/CT windowing (WW/WL), inversion, pseudocolor LUTs, zoom, and pan execute locally with zero round-trip latency. 3D VR and Surface rendering stay on the backend VTK GPU pipeline with WebP or WebRTC transport.
- **State Consistency & Mode Switching:** Enforces `Remote frameId / dataVersion` contract checks and includes a runtime `ImagingMode` hot-switch controller alongside foundational `Hybrid-Volume` and `Pure Client` providers.
- **Shared Imaging Kernel (Isotome):** 23 backend services share [Isotome](https://github.com/junforge-dev/isotome) (`isotome-core`, `isotome-ai`, `isotome-pacs`) with VoxPlane so pixel codecs, geometry resampling, PET quantification, and QA algorithms stay consistent.
- **Safe Archive Ingestion:** Supports DICOM files, folders, and ZIP / 7z / RAR archives with strict path-traversal, entry-count, unpacked-size, and compression-ratio limits on the server.

## Capabilities

| Area | Capabilities |
| --- | --- |
| **Import & PACS** | Local files, folders, drag-and-drop, and ZIP/7z/RAR archives; DICOMweb (QIDO-RS / WADO-RS) and traditional DIMSE (C-ECHO / C-FIND / C-GET) query & retrieval. |
| **2D & Comparison** | Stack viewing, Montage grids, multi-series Compare, custom Layout; instant local windowing, inversion, pseudocolor LUTs, zoom, pan, rotate, flip, and synchronized scrolling. |
| **MPR, CPR & 4D** | Orthogonal and oblique tri-planar MPR, MIP/thick slabs, linked crosshair rotation; curved planar reformation (CPR path editing, unfolded view, cross-sections, export); 4D multi-phase playback with FPS control. |
| **3D Visualization** | Backend VTK Volume Rendering and Surface rendering with adaptive presets (AAA/CT/CTA/MR/CBCT), remove-bed, freeform clipping, standard anatomical orientations, and WebP / WebRTC transport. |
| **PET/CT Fusion** | CT, PET, and fused views with four-pane/single-pane switching, SUV/SUL/%ID/g quantitative units, intensity range controls, manual rigid registration, and saved transforms. |
| **Measurements & Workspaces** | Line, angle, curve, rectangle, ellipse, and freeform measurements plus text/arrow annotations, live drafts, ROI statistics, and workspace document save/restore. |
| **Segmentation & VOI** | MPR threshold segmentation, spherical VOIs, mask overlays, and region management. Load a binary DICOM SEG and its source images in the same workspace. Double-click the SEG to edit individual segments slice by slice and export a new DICOM SEG. |
| **Local AI (CT)** | TotalSegmentator CT organ and renal cyst segmentation, MONAI lung nodule candidate detection, and PyRadiomics radiomics (requires separate local Python/model setup; weights are not bundled). |
| **CT Physical QA** | Point-source Bead MTF, wire Ramp FWHM and slice thickness, and CT water phantom QA (CT number, noise, uniformity, and external air reports). |
| **DICOM & Export** | DICOM tag tree inspection, VR-aware editing, batch tag edits, selective metadata copies (pixels unchanged), and PNG (native/HD/2K/4K/overlay preview), DICOM, DICOM SR, and GSPS export. |

## Scope & Limitations

- **Research & Viewing Disclaimer:** Intended for medical image viewing, education, and research workflows—not a certified clinical diagnostic medical device. AI and automated outputs require human review.
- **Metadata Export Limits:** Selective DICOM metadata copies update only selected tags and do not remove burned-in text from pixels; this is not a compliant anonymization pipeline.
- **Channel & Feature Scope:** `Hybrid-Volume` and `Pure Client` providers currently have underlying implementation and unit tests only and are not wired into default viewports. `Compare MPR` and `CT Perfusion` are available in [VoxPlane](https://github.com/junforge-dev/voxplane).

## Demos & Screenshots

<img src="./screenshots/basic_operations_demo.gif" alt="DicomVision basic operations demo" width="880">

| Workspace home | Loaded series |
| --- | --- |
| <img src="./screenshots/home_page.png" alt="DicomVision workspace home" width="420"> | <img src="./screenshots/home_page_loaded_series.png" alt="Loaded DICOM series workspace" width="420"> |

| PET/CT Fusion | PET/CT manual registration |
| --- | --- |
| <img src="./screenshots/pet_ct_fusion.png" alt="PET/CT Fusion viewer" width="420"> | <img src="./screenshots/pet_ct_fusion_registration.png" alt="PET/CT manual registration" width="420"> |

| MPR and oblique rotation | 4D phases |
| --- | --- |
| <img src="./screenshots/mpr_rotate.png" alt="MPR oblique rotation" width="420"> | <img src="./screenshots/4D.png" alt="4D phase playback" width="420"> |

| MTF/FWHM | Segmentation and VOI |
| --- | --- |
| <img src="./screenshots/mtf_fwhm_1.png" alt="MTF and FWHM analysis" width="420"> | <img src="./screenshots/segmentation_voi.png" alt="MPR threshold segmentation and VOI" width="420"> |

| Water phantom QA | Light theme |
| --- | --- |
| <img src="./screenshots/water_phantom_qa.png" alt="Water phantom QA" width="420"> | <img src="./screenshots/theme_light.png" alt="Light theme" width="420"> |

| PACS data sources | PACS Browser |
| --- | --- |
| <img src="./screenshots/pacs_dicom_import.png" alt="PACS DICOMweb and DIMSE settings" width="420"> | <img src="./screenshots/pacs_dicom_import_1.png" alt="PACS Browser query and import" width="420"> |

| Measurement tools | DICOM Tags |
| --- | --- |
| <img src="./screenshots/measure_line_angle_rect_ellipse.png" alt="Measurement tools" width="420"> | <img src="./screenshots/dicomTags.png" alt="DICOM Tag viewer" width="420"> |

| Drag-and-drop import | DICOM metadata copy |
| --- | --- |
| <img src="./screenshots/drap_import.png" alt="Drag-and-drop DICOM import" width="420"> | <img src="./screenshots/deIndentifyExport.png" alt="DICOM metadata field selection" width="420"> |

<details>
<summary>Expand mobile Web responsive screenshots and demo</summary>

<img src="./screenshots/mobile_use_gif.gif" alt="DicomVision mobile demo" width="380">

| Mobile home | Mobile 2D | Mobile MPR |
| --- | --- | --- |
| <img src="./screenshots/mobile_home_page.png" alt="Mobile home" width="240"> | <img src="./screenshots/mobile_2d.png" alt="Mobile 2D viewer" width="240"> | <img src="./screenshots/mobile_mpr.png" alt="Mobile MPR" width="240"> |

| Mobile 4D | Mobile PET/CT | Mobile settings |
| --- | --- | --- |
| <img src="./screenshots/mobile_4D.png" alt="Mobile 4D" width="240"> | <img src="./screenshots/mobile_pet_ct_fusion.png" alt="Mobile PET/CT Fusion" width="240"> | <img src="./screenshots/mobile_setting.png" alt="Mobile settings" width="240"> |

</details>

## Quick Start

### 1. Start the Backend (DicomVisionServer)

```bash
cd ../DicomVisionServer
uv sync
uv run python run.py
```

Default endpoints: `http://127.0.0.1:8000` (OpenAPI: `/docs`, Socket.IO: `/socket.io`).

### 2. Start Desktop or Web Client (DicomVisionClient)

```bash
cd ../DicomVisionClient
npm install

# Start Electron desktop development runtime
npm run dev

# Or start standalone Web Vite dev server
npm run dev:web
```

Point Electron to a custom backend origin:

```bash
DICOM_VISION_SERVER_ORIGIN=http://127.0.0.1:8000 npm run dev
```

Build production static web assets:

```bash
VITE_BACKEND_ORIGIN=https://your-backend.example.com VITE_WEB_APP_MODE=web npm run build:web
```

## Development & Release

### Common Scripts

- `npm run dev`: start Electron desktop development runtime
- `npm run dev:web`: start Vite web dev server
- `npm run build`: build Electron `main`, `preload`, and `renderer`
- `npm run build:web`: build standalone web bundle into `dist-web/`
- `npm run preview`: preview built Electron bundle locally
- `npm run typecheck`: run `vue-tsc` and `tsc` checks
- `npm run test:run`: run full Vitest unit test suite
- `VITE_CLIENT_SLICE_RENDERING=1 npm run test:e2e`: run Playwright E2E suite (default numeric-slice pipeline)
- `npm run generate:api-types`: regenerate frontend types from Server OpenAPI
- `npm run release:win`: build embedded backend bundle and package Windows installer
- `npm run release:mac`: build embedded backend bundle and package macOS DMG/ZIP
- `npm run release:mac:publish -- --tag vX.Y.Z`: generate checksums and upload macOS assets to GitHub Release

### Release Workflow

1. Push matching `vX.Y.Z` tags to both `DicomVisionServer` and `DicomVisionClient`.
2. The tag stages a draft with the Windows installer, static Web archive and Windows server. Verify both commits, assets and SHA-256 before publishing to the configured channel.
3. Local macOS builds are for verification. Distribution requires signing and notarization.

For backend APIs, configuration, Docker, and PyInstaller bundling details, see [DicomVisionServer README](https://github.com/junforge-dev/DicomVisionServer).

## Contact & Feedback

Feedback, bug reports, and contributions are welcome: `5769389@qq.com`
