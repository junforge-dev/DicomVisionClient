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
z, y, x = np.indices((32, 64, 80))
body = ((x - 40) / 29) ** 2 + ((y - 32) / 23) ** 2 < 1
values = np.where(body, x * 3 + y * 2 + z * 4 - 200, -1000).astype(np.int16)
write_ct_series(target, volume_hu=values, spacing_zyx_mm=(2, 1.5, .75))
comparison = target.parent / "e2e-compare-series"
write_ct_series(comparison / "a", volume_hu=values[:16], series_description="Comparison A")
write_ct_series(comparison / "b", volume_hu=values[::2] + 50, series_description="Comparison B")
write_pet_bqml_series(target.parent / "e2e-pet-series", np.full((16, 48, 48), 5000))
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
