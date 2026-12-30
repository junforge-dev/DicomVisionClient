"""Optional end-to-end file exchange. Run with VoxPlane's locked interpreter."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pydicom


def grid_mask(path, sources):
    """Use referenced SOPs and patient positions, independently of either viewer."""
    dataset = pydicom.dcmread(path)
    assert dataset.SOPClassUID == pydicom.uid.SegmentationStorage
    assert dataset.SegmentationType == "BINARY"
    assert len(dataset.SegmentSequence) == 1
    assert dataset.StudyInstanceUID == sources[0].StudyInstanceUID
    assert dataset.FrameOfReferenceUID == sources[0].FrameOfReferenceUID
    lookup = {d.SOPInstanceUID: i for i, d in enumerate(sources)}
    assert len(lookup) == 4
    referenced, = dataset.ReferencedSeriesSequence
    assert referenced.SeriesInstanceUID == sources[0].SeriesInstanceUID
    assert {r.ReferencedSOPInstanceUID for r in referenced.ReferencedInstanceSequence} == set(lookup)
    grid = np.zeros((4, 9, 11), dtype=bool)
    seen = set()
    for plane, group in zip(dataset.pixel_array, dataset.PerFrameFunctionalGroupsSequence, strict=True):
        image, = group.DerivationImageSequence[0].SourceImageSequence
        z = lookup[image.ReferencedSOPInstanceUID]
        assert z not in seen
        seen.add(z)
        position = group.PlanePositionSequence[0].ImagePositionPatient
        np.testing.assert_allclose(position, sources[z].ImagePositionPatient, atol=1e-6, rtol=0)
        grid[z] = plane
    return dataset, grid


def verify(root, edited):
    from voxplane.core.dicom_scanner import DicomFolderScanner
    from voxplane.core.segmentation_import import read_segmentation
    from voxplane.core.volume_manager import VolumeManager

    folder = root / "source"
    sources = sorted((pydicom.dcmread(p) for p in folder.glob("*.dcm")), key=lambda ds: int(ds.InstanceNumber))
    series, = list(DicomFolderScanner().scan(folder, can_publish=lambda: False))[-1].series
    assert [i.sop_instance_uid for i in series.instances] == [d.SOPInstanceUID for d in sources]
    volume = VolumeManager().get_or_build(series)
    z, y, x = np.indices((4, 9, 11))
    hu = 100 + 11 * y + x + z
    np.testing.assert_array_equal(volume.modality_pixels, hu)
    expected = ((hu >= 150) & (z >= 1) & (z <= 2) & (y >= 2) & (y <= 6) & (x >= 2) & (x <= 8))
    original, before = grid_mask(next(root.glob("*/SEG-001.dcm")), sources)
    np.testing.assert_array_equal(before, expected)
    if edited is None:
        return

    result, after = grid_mask(edited, sources)
    assert result.SeriesInstanceUID != original.SeriesInstanceUID
    assert result.SOPInstanceUID != original.SOPInstanceUID
    assert result.SegmentSequence[0].TrackingUID == original.SegmentSequence[0].TrackingUID
    expected[0, 0, 1:4] = True
    np.testing.assert_array_equal(after, expected)
    (record,), evaluations = read_segmentation(edited, volume, series.instances)
    mask = np.zeros_like(expected)
    offset, patch = record["mask_offset"], record["mask"]
    mask[tuple(slice(a, a + n) for a, n in zip(offset, patch.shape, strict=True))] = patch
    np.testing.assert_array_equal(mask, expected)
    assert evaluations[record["id"]].metrics["count"] == 40
    assert record["tracking_uid"] == original.SegmentSequence[0].TrackingUID
    print("Verified 396 HU values and 396 mask voxels (37 -> 40), tracking and source references.")


if __name__ == "__main__":
    checkout, root = map(Path, sys.argv[1:3])
    if len(sys.argv) == 3:
        # Reuse the desktop's oblique CT test input and its normal SEG writer.
        sys.path.insert(0, str(checkout / "tests"))
        from test_dicom_results import segmentation, source
        from voxplane.core.dicom_results import write_results

        root.mkdir(parents=True)
        series, volume = source.__wrapped__(root)
        _, count = write_results(root, segments=[segmentation(series, volume)], report=False)
        assert count == 1
    verify(root, Path(sys.argv[3]) if len(sys.argv) == 4 else None)
