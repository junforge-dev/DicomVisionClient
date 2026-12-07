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
if "--qa-only" in sys.argv[2:]:
    sys.exit(0)
z, y, x = np.indices((32, 64, 80))
body = ((x - 40) / 29) ** 2 + ((y - 32) / 23) ** 2 < 1
values = np.where(body, x * 3 + y * 2 + z * 4 - 200, -1000).astype(np.int16)
write_ct_series(target, volume_hu=values, spacing_zyx_mm=(2, 1.5, .75))
comparison = target.parent / "e2e-compare-series"
write_ct_series(comparison / "a", volume_hu=values[:16], series_description="Comparison A")
write_ct_series(comparison / "b", volume_hu=values[::2] + 50, series_description="Comparison B")
write_pet_bqml_series(target.parent / "e2e-pet-series", np.full((16, 48, 48), 5000))
_, fy, fx = np.indices((12, 48, 48))
for directory, ct_field, pet_field in (
    ("e2e-fusion-series", np.full(fx.shape, 30), np.full(fx.shape, 5000)),
    ("e2e-gradient-fusion", 30 + fx + fy, 5000 + 200*fx + 40*fy),
):
    fusion = target.parent / directory
    study, reference = generate_uid(), generate_uid()
    write_ct_series(fusion / "ct", ct_field, spacing_zyx_mm=(2, 2, 2),
                    study_uid=study, frame_of_reference_uid=reference, series_description="Fusion CT truth")
    pet = write_pet_bqml_series(fusion / "pt", pet_field,
                                injected_dose_bq=100_000_000, radionuclide_half_life_s=3600,
                                injection_datetime="20260101110000", acquisition_datetime="20260101120000")
    for path in pet.paths:
        ds = pydicom.dcmread(path)
        ds.PatientID, ds.StudyInstanceUID, ds.FrameOfReferenceUID = "SYNTHETIC-TRUTH", study, reference
        ds.SeriesType = ["STATIC", "IMAGE"]
        ds.save_as(path, enforce_file_format=True)
write_mr_series(target.parent / "e2e-mr-series", np.where(body, x + y + z, -32768),
                window=(.12, 0), padding=-32768, photometric="MONOCHROME1")
phases = target.parent / "e2e-four-d-series"
study_uid = generate_uid()
for index, percent in enumerate((0, 50)):
    root = phases / str(index)
    write_ct_series(root, volume_hu=values[:16] + index * 100, series_description=f"4D E2E {percent}%")
    for path in root.glob("*.dcm"):
        dataset = pydicom.dcmread(path)
        dataset.StudyInstanceUID = study_uid
        dataset.save_as(path, enforce_file_format=True)
