"""Write a local, synthetic study and emit full-resolution numeric slice references."""
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
from isotome_core.codec_check import htj2k_sample
from isotome_core.pixel_codecs import decode_pixels
from pydicom.uid import HTJ2K, HTJ2KLossless, HTJ2KLosslessRPCL, generate_uid

folder, syntax = Path(sys.argv[1]), sys.argv[2]
folder.mkdir(parents=True, exist_ok=True)
study, series, frame = (generate_uid() for _ in range(3))
references = []
for z in range(3):
    ds = htj2k_sample(syntax)
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study, series, frame
    ds.PatientName = "HTJ2K^Demo"
    ds.PatientID, ds.SeriesDescription = "SYNTHETIC", "HTJ2K test CT"
    ds.InstanceNumber, ds.SeriesNumber = z + 1, 1
    ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [0, 0, 2 * z]
    ds.PixelSpacing, ds.SliceThickness = [0.8, 0.8], 2
    ds.RescaleSlope, ds.RescaleIntercept, ds.RescaleType = 0.5, -1024 + z, "HU"
    ds.WindowCenter = -1024 if syntax == HTJ2KLossless else 0
    ds.WindowWidth = 2048
    ds.save_as(folder / f"{z}.dcm", enforce_file_format=True)
    ramp = np.arange(4096, dtype=np.float32).reshape(64, 64)
    if syntax == HTJ2KLossless:
        ramp -= 2048
    elif syntax == HTJ2K:
        decoded = decode_pixels(ds).astype(np.float32)
        assert 0 < np.abs(decoded - ramp).max() <= 4
        ramp = decoded
    else:
        assert syntax == HTJ2KLosslessRPCL
    hu = (ramp * 0.5 - 1024 + z).astype("<f4")
    references.append({"sop": ds.SOPInstanceUID, "sha256": hashlib.sha256(hu.tobytes()).hexdigest()})
print(json.dumps(references))
