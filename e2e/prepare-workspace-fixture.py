"""Local TAG workspace sources, plus an otherwise identical one-pixel revision."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from pydicom import dcmread
from pydicom.uid import generate_uid

sys.path.insert(0, str(Path.cwd()))
from tests.support.dicom_phantoms import write_ct_series


def main(root: Path, numeric_stack: bool = False):
    study = generate_uid()
    sources = []
    for number, count in enumerate([2, 3], start=1):
        title = f"Workspace phantom {number}"
        pixels = np.full((count, 16, 16), number)
        if numeric_stack and number == 2:
            z, y, x = np.indices((7, 64, 80))
            pixels = np.where(((x - 40) / 29)**2 + ((y - 32) / 23)**2 < 1,
                              6*x + 3*y + 45*z - 280, -1000)
        series = write_ct_series(
            root / "originals" / str(number), pixels,
            study_uid=study, series_description=title,
        )
        files = []
        for i, original in enumerate(series.paths, start=1):
            # Multi-file web uploads flatten directories, so names must be distinct.
            path = original.rename(original.with_name(f"series-{number}-{i}.dcm"))
            ds = dcmread(path)
            ds.InstanceNumber = i
            ds.SeriesNumber = number
            ds.ImageComments = f"Phantom {number} instance {i}"
            ds.save_as(path, enforce_file_format=True)
            files.append(str(path))
        sources.append({"title": title, "files": files})
        if numeric_stack and number == 2:
            sources[-1]["frameHashes"] = [
                hashlib.sha256(frame.astype("<f4").tobytes()).hexdigest() for frame in pixels
            ]

    original = Path(sources[1]["files"][-1])
    changed = root / "changed" / original.name
    changed.parent.mkdir()
    ds = dcmread(original)
    pixels = bytearray(ds.PixelData)
    pixels[0] ^= 1
    ds.PixelData = bytes(pixels)
    ds.save_as(changed, enforce_file_format=True)
    assert sum(a != b for a, b in zip(original.read_bytes(), changed.read_bytes(), strict=True)) == 1
    print(json.dumps({"sources": sources, "changed": str(changed)}))


if __name__ == "__main__":
    main(Path(sys.argv[1]), "--numeric-stack" in sys.argv[2:])
