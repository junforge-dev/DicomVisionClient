"""An explicit physical phantom for numeric transport browser tests."""

import sys
from pathlib import Path

import numpy as np
import pydicom
from pydicom.uid import generate_uid

sys.path.insert(0, str(Path.cwd()))
from tests.support.dicom_phantoms import write_ct_series, write_pet_bqml_series, write_mr_series

target = Path(sys.argv[1]).resolve()
if target.name != "e2e-dicom-series" or target.parent.name != "test-results":
    raise ValueError("The phantom must stay inside the browser test output directory")
qz, qy, qx = np.indices((2, 128, 144))
qa = np.where((qx - 72)**2 + (qy - 64)**2 <= 30**2, 2 + 20*qz, -1000 + (qx + qy) % 5 + qz)
write_ct_series(target.parent / "e2e-water-series", qa, spacing_zyx_mm=(2, 1, 1), series_description="Water QA truth")
write_ct_series(target.parent / "e2e-air-series", -1000 + (qx + qy) % 5, spacing_zyx_mm=(2, 1, 1), series_description="Air without water")
my, mx = np.mgrid[-64:65, -64:65]
wire = np.rint(70 + (np.abs(my) <= 18) * 2000 * np.exp(-.5 * (mx / 4)**2)).astype(np.int16)
write_ct_series(target.parent / "e2e-ramp-series", np.stack([wire,wire]), spacing_zyx_mm=(2,.5,.25),
                series_description="Wire ramp profile truth")
bead = np.rint(200 + 1000*np.exp(-.5*((mx/2)**2 + (my/3)**2))).astype(np.int16)
write_ct_series(target.parent / "e2e-mtf-series", np.stack([bead, bead]),
                spacing_zyx_mm=(2,.7,.4), series_description="Anisotropic MTF truth")
# Constant within each patient coronal plane, distinct from axial and sagittal slices.
coronal = np.broadcast_to(8 + 3*np.arange(41)[None,:,None], (33,41,57))
write_ct_series(target.parent / "e2e-mpr-sr-series", coronal, spacing_zyx_mm=(1.2,1.5,.8),
                origin_patient_mm=(32,-45,81), series_description="Coronal SR truth")
# Keep five ordered source planes. The fourth cannot identify its own pixels.
gap = write_ct_series(target.parent / "e2e-source-gap",
                      np.broadcast_to(400 * np.arange(-2, 3)[:, None, None], (5, 64, 80)),
                      series_description="Source gap")
broken = pydicom.dcmread(gap.paths[3])
del broken.SOPInstanceUID
broken.save_as(gap.paths[3], enforce_file_format=True)
# Registration import and source validation also run in remote rendering mode.
_, fy, fx = np.indices((12, 48, 48))
for directory, ct_field, pet_field in (
    ("e2e-fusion-series", np.full(fx.shape, 30), np.full(fx.shape, 5000)),
    ("e2e-gradient-fusion", 30 + fx + fy, 5000 + 200*fx + 40*fy),
    ("e2e-conflicting-issuers", 30 + fx + fy, 5000 + 200*fx + 40*fy),
):
    fusion = target.parent / directory
    study, reference = generate_uid(), generate_uid()
    ct = write_ct_series(fusion / "ct", ct_field, spacing_zyx_mm=(2, 2, 2),
                    study_uid=study, frame_of_reference_uid=reference, series_description="Fusion CT truth")
    pet = write_pet_bqml_series(fusion / "pt", pet_field,
                                injected_dose_bq=100_000_000, radionuclide_half_life_s=3600,
                                injection_datetime="20260101110000", acquisition_datetime="20260101120000")
    ct_name = pydicom.dcmread(ct.paths[0], stop_before_pixels=True).PatientName
    for path in pet.paths:
        ds = pydicom.dcmread(path)
        ds.PatientID, ds.StudyInstanceUID, ds.FrameOfReferenceUID = "SYNTHETIC-TRUTH", study, reference
        ds.PatientName = ct_name
        ds.SeriesType = ["STATIC", "IMAGE"]
        ds.save_as(path, enforce_file_format=True)
    # Legacy services omit the grouping token. The create API still has to reject this pair.
    if directory == "e2e-conflicting-issuers":
        for series, issuer in [(ct, "synthetic-issuer-one"), (pet, "synthetic-issuer-two")]:
            for path in series.paths:
                ds = pydicom.dcmread(path)
                ds.PatientID, ds.IssuerOfPatientID = "SYNTHETIC-TRUTH", issuer
                ds.PatientName, ds.SeriesNumber = "Fusion^Example", 1 if series is ct else 2
                ds.save_as(path, enforce_file_format=True)
z, y, x = np.indices((32, 64, 80))
body = ((x - 40) / 29) ** 2 + ((y - 32) / 23) ** 2 < 1
values = np.where(body, x * 3 + y * 2 + z * 4 - 200, -1000).astype(np.int16)
# Both rendering paths must invalidate a withdrawn 4D cycle.
phases = target.parent / "e2e-four-d-series"
study_uid, frame_uid = generate_uid(), generate_uid()
for index, percent in enumerate((0, 50)):
    root = phases / str(index)
    write_ct_series(
        root,
        volume_hu=values[:16] + index * 100,
        study_uid=study_uid,
        frame_of_reference_uid=frame_uid,
        series_description=f"4D E2E {percent}%",
    )
# Two ordinary stacks. Only the first slice of B is calibrated like A.
windows = target.parent / "e2e-window-series"
window_study_uid, window_frame_uid = generate_uid(), generate_uid()
for name in ("A", "B"):
    series = write_ct_series(
        windows / name, values[:3], study_uid=window_study_uid,
        frame_of_reference_uid=window_frame_uid, series_description=f"Linked {name}",
    )
    for index, path in enumerate(series.paths):
        image = pydicom.dcmread(path)
        image.RescaleType = "HU" if name == "A" or index == 0 else "Bq/ml"
        if name == "A":
            image.WindowWidth, image.WindowCenter = 256, 128
        elif index == 0:
            image.WindowWidth, image.WindowCenter = 420, 66
        else:
            image.WindowWidth, image.WindowCenter = 700, 1152
        image.save_as(path, enforce_file_format=True)

# Different patients, studies and marker positions for testing the frame handoff.
for name, column in (("A", 20), ("B", 60)):
    phantom = np.full((17, 65, 81), -900, dtype=np.int16)
    phantom[:, 15:51, column-5:column+5] = 200
    # The central sagittal plane misses the main bar. Keep the second
    # marker off the central coronal plane, on the same side of the image.
    row = 12 if name == "A" else 52
    phantom[:, row-4:row+4, 36:45] = 200
    series = write_ct_series(
        target.parent / "e2e-frame-owners" / name, phantom,
        spacing_zyx_mm=(2, 1, 1), series_description=f"Frame {name}",
        study_uid=generate_uid(), series_uid=generate_uid(), frame_of_reference_uid=generate_uid(),
    )
    for path in series.paths:
        image = pydicom.dcmread(path)
        image.PatientID = f"PHANTOM-{name}"
        image.PatientName = f"Synthetic^Owner{name}"
        image.IssuerOfPatientID = f"TEST-{name}"
        image.WindowWidth, image.WindowCenter = 1200, -300
        image.save_as(path, enforce_file_format=True)

# The remote run creates its own primary CT. Both modes need the comparison,
# PET and MR inputs even when a fresh test root is used.
if "--remote" not in sys.argv[2:]:
    write_ct_series(target, volume_hu=values, spacing_zyx_mm=(2, 1.5, .75))
comparison = target.parent / "e2e-compare-series"
write_ct_series(comparison / "a", volume_hu=values[:16], series_description="Comparison A")
write_ct_series(comparison / "b", volume_hu=values[::2] + 50, series_description="Comparison B")
write_pet_bqml_series(target.parent / "e2e-pet-series", np.full((16, 48, 48), 5000))
write_mr_series(target.parent / "e2e-mr-series", np.where(body, x + y + z, -32768),
                window=(.12, 0), padding=-32768, photometric="MONOCHROME1")
