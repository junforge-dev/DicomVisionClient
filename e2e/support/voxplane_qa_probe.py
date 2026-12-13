"""Run the user-selected VoxPlane checkout on the same source samples as the browser."""
import argparse
import json
import math
import sys
from pathlib import Path
from types import SimpleNamespace

import pydicom
from pydicom.pixels import apply_modality_lut


def ramp_reference(folder, response):
    from voxplane.core.ramp_fwhm import compute_ramp_fwhm, ramp_slice_thickness

    uid = response["sourceSlice"]["sopInstanceUid"]
    for path in folder.rglob("*.dcm"):
        dataset = pydicom.dcmread(path)
        if str(dataset.SOPInstanceUID) == uid:
            break
    else:
        raise ValueError("The selected ramp frame is missing from the fixture")
    left, top, right, bottom = response["pixelBounds"]
    pixels = apply_modality_lut(dataset.pixel_array, dataset)
    result = compute_ramp_fwhm(
        pixels[top:bottom + 1, left:right + 1], *map(float, dataset.PixelSpacing),
        direction=response["direction"],
        analysis_method="gaussian" if response["requestedMethod"] == "gaussian" else "direct_fft",
    )
    return {"profile": result.profile, "fwhmMm": result.fwhm,
            "thicknessMm": ramp_slice_thickness(result.fwhm, response["angleDegrees"])}


def bead_reference(path, corners):
    from voxplane.core.bead_mtf import compute_mtf_with_context, extract_rect_pixels, gaussian_equivalent_from_mtf10

    dataset = pydicom.dcmread(path)
    pixels = apply_modality_lut(dataset.pixel_array, dataset)
    points = [SimpleNamespace(column=x, row=y) for x, y in corners]
    roi = extract_rect_pixels(pixels, points)
    origin = (math.ceil(min(p.row for p in points)), math.ceil(min(p.column for p in points)))

    def measure(method, stability=False):
        return compute_mtf_with_context(roi, *map(float, dataset.PixelSpacing), context=(pixels, origin),
                                        analysis_method=method, check_stability=stability)

    def metrics(result):
        return {metric + suffix: getattr(axis, metric)
                for suffix, axis in (("W", result.x), ("H", result.y)) for metric in ("mtf50", "mtf10", "fwhm")}

    direct = measure("direct_fft")
    weighted = measure("tukey_fft", stability=True)
    gaussian = measure("gaussian")
    equivalent = gaussian_equivalent_from_mtf10(direct)
    sensitivity = {}
    for key, axis in (("w", weighted.x), ("h", weighted.y)):
        sensitivity.setdefault("baseline110", {})[key] = {"mtf50": axis.mtf50, "mtf10": axis.mtf10}
        for sample in axis.sensitivity:
            sensitivity.setdefault(sample.variant, {})[key] = {"mtf50": sample.mtf50, "mtf10": sample.mtf10}
    return {**metrics(direct), "sampleCount": int(roi.size), "weighted": metrics(weighted),
            "gaussianActual": gaussian.analysis_method, "gaussian": metrics(gaussian),
            "equivalent50": [equivalent.x.mtf50, equivalent.y.mtf50], "sensitivity": sensitivity}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("analysis", choices=("ramp", "bead"))
    parser.add_argument("dicom", type=Path)
    parser.add_argument("selection", type=json.loads)
    args = parser.parse_args()
    source = args.source / "src" if (args.source / "src" / "voxplane").is_dir() else args.source
    if not (source / "voxplane" / "__init__.py").is_file():
        parser.error("VOXPLANE_SOURCE must point to a VoxPlane checkout or its src directory")
    sys.path.insert(0, str(source.resolve()))
    probe = ramp_reference if args.analysis == "ramp" else bead_reference
    print(json.dumps(probe(args.dicom, args.selection), allow_nan=False))
