"""A privacy-free volume for legacy MPR UI geometry assertions."""

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path.cwd()))
from tests.support.dicom_phantoms import write_ct_series

target = Path(sys.argv[1]).resolve()
if target.name != "e2e-mpr-series" or target.parent.name != "test-results":
    raise ValueError("The phantom must stay inside the browser test output directory")
z, y, x = np.indices((27, 329, 512))
values = (x + 2 * y + 30 * z - 900).astype(np.int16)
write_ct_series(target, values, spacing_zyx_mm=(0.9765625,) * 3,
                series_description="MPR geometry truth")
