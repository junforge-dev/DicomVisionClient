"""Create a new, reusable, single-series respiratory CT phantom (never overwrite input)."""

import sys
from pathlib import Path

import numpy as np
from pydicom.uid import generate_uid

sys.path.insert(0, str(Path.cwd()))
from tests.support.dicom_phantoms import write_ct_series

target = Path(sys.argv[1])
target.mkdir(parents=True, exist_ok=False)
study, series, reference = (generate_uid() for _ in range(3))
k, j, i = np.ogrid[:65, :65, :65]
for phase, dx in ((1, 0), (2, 3)):
    spheres = ((k-43)**2 + (j-22)**2 + (i-45-dx)**2 < 36) | ((k-18)**2 + (j-46)**2 + (i-19-dx)**2 < 36)
    volume = np.where(spheres, 50, -850)
    images = write_ct_series(target, volume, spacing_zyx_mm=(1, 1, 1), study_uid=study,
                             series_uid=series, frame_of_reference_uid=reference,
                             temporal_position_identifier=phase, series_description="Respiratory nodule QA")
    for path in images.paths:
        path.rename(target / f"T{phase}-{path.name}")
