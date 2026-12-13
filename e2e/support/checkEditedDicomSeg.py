"""Check the application's download against a small, overlapping Slicer phantom."""
import sys
from pathlib import Path

import highdicom as hd
import numpy as np
import pydicom

fixture, output = map(Path, sys.argv[1:])
sources = sorted(
    (pydicom.dcmread(p, stop_before_pixels=True) for p in (fixture / 'source').glob('*.dcm')),
    key=lambda ds: int(ds.InstanceNumber),
)
uids = [ds.SOPInstanceUID for ds in sources]
original = pydicom.dcmread(fixture / 'seg/source-seg.dcm', stop_before_pixels=True)
derived = hd.seg.segread(output)
assert derived.SOPClassUID == original.SOPClassUID
assert derived.SOPInstanceUID != original.SOPInstanceUID
assert derived.SeriesInstanceUID != original.SeriesInstanceUID
assert derived.FrameOfReferenceUID == original.FrameOfReferenceUID == sources[0].FrameOfReferenceUID
assert derived.StudyInstanceUID == original.StudyInstanceUID
assert derived.SegmentationType == 'BINARY'
labels = [d.SegmentLabel for d in derived.SegmentSequence]
assert set(labels) == {'Target A', 'Reference B'}
numbers = [int(d.SegmentNumber) for d in derived.SegmentSequence]
pixels = derived.get_pixels_by_source_instance(
    uids, segment_numbers=numbers, assert_missing_frames_are_empty=True,
)
expected = np.zeros((5, 32, 32, 2), dtype=bool)
a, b = labels.index('Target A'), labels.index('Reference B')
expected[1, 12:16, 13:18, a] = True
expected[2, 10:15, 12:18, a] = True
expected[2, 12:18, 15:20, b] = True
expected[4, 9:12, 9:12, b] = True
expected[2, 13, 16, a] = False
expected[0, 17, 19, a] = True
np.testing.assert_array_equal(pixels, expected)
