"""Independent patient-space landmarks, screen labels and downloaded glyph oracle."""
import json
import sys
from pathlib import Path

import numpy as np
import pydicom
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import find_objects, label

root = Path(sys.argv[1])
guides = json.loads((root / "screen-guides.json").read_text())
ds = pydicom.dcmread(root / "phantom" / "A" / "IM0002.dcm")
np.testing.assert_equal(ds.ImageOrientationPatient, [1, 0, 0, 0, 1, 0])
np.testing.assert_equal(ds.PixelSpacing, [1, 1])
sides = ("top", "right", "bottom", "left")
letters = ("A", "L", "P", "R")
errors = []
report = {"numeric": guides["numeric"]}
screen_templates = {}


def components(mask):
    groups, _ = label(mask)
    return [(q[1].start, q[0].start, q[1].stop, q[0].stop)
            for q in find_objects(groups) if q is not None]


# +column is patient Left, +row is Posterior. Identify the original anterior/right
# tall marker and posterior/left wide marker by position in the DICOM source.
src = sorted(components(ds.pixel_array == 975))
assert src == [(20, 23, 26, 32), (65, 58, 79, 64)], src


def trimmed(mask):
    y, x = np.nonzero(mask)
    return mask[y.min():y.max()+1, x.min():x.max()+1] if x.size else np.empty((0, 0), bool)


def glyph(letter, size, color):
    tile = Image.new("RGB", (128, 128))
    ImageDraw.Draw(tile).text((10, 10), letter, font=ImageFont.load_default(size=size), fill=tuple(color))
    return trimmed(np.max(np.abs(np.array(tile, dtype=int) - color), axis=2) <= 52)


for name in ("before", "after", "download"):
    rotated = name != "before"
    meta = guides["after" if rotated else "before"]
    pixels = np.array(Image.open(root / (name + ".png")).convert("RGB"), dtype=int)
    h, w = pixels.shape[:2]
    css_w, css_h = meta["size"]
    sx, sy = w / css_w, h / css_h
    # Both markers lie inside the image's central 66%; exclude chrome and
    # annotation glyphs. Reference image is a 96x96 square with 1mm spacing.
    span = min(w, h)
    x0, y0 = int(w/2 - span/3), int(h/2 - span/3)
    roi = pixels[y0:int(h/2 + span/3), x0:int(w/2 + span/3)]
    neutral = (roi.min(axis=2) >= 230) & (roi.max(axis=2) - roi.min(axis=2) <= 2)
    boxes = [(x+x0, y+y0, r+x0, b+y0) for x,y,r,b in components(neutral) if (r-x)*(b-y) > 20]
    landmarks = []
    for x,y,r,b in src:
        col, row = (x+r)/2 - 48, (y+b)/2 - 48
        # A clockwise quarter turn sends a rightward vector down and a downward vector left.
        dx, dy = (-row, col) if rotated else (col, row)
        target = np.array([w/2 + dx*span/96, h/2 + dy*span/96])
        matches = [box for box in boxes if np.linalg.norm((np.array(box[:2])+box[2:])/2-target) <= span/96]
        landmarks.append({"expected_center": target.tolist(), "boxes": matches})
        if len(matches) != 1:
            errors.append(f"{name}: missing or ambiguous landmark at {target}")
        else:
            l,t,right,bottom = matches[0]
            if (right-l > bottom-t) != ((b-y > r-x) if rotated else (r-x > b-y)):
                errors.append(f"{name}: incorrect marker shape at {target}")

    observed = {}
    dom = {}
    for guide in meta["directions"]:
        x,y,bw,bh = guide["rect"]
        nx, ny = (x+bw/2)/css_w, (y+bh/2)/css_h
        side = sides[int(np.argmin([ny, 1-nx, 1-ny, nx]))]
        if side in observed:
            errors.append(f"{name}: two labels on {side}")
        crop = pixels[max(0, int((y-5)*sy)):int((y+bh+5)*sy)+1,
                      max(0, int((x-5)*sx)):int((x+bw+5)*sx)+1]
        mask = trimmed(np.max(np.abs(crop-guide["rgb"]), axis=2) <= 52)
        if name != "download":
            dom[side] = guide["text"]
            if not mask.size:
                observed[side] = "missing"
                continue
            tile = Image.fromarray(mask.astype(np.uint8)*255).resize((48, 48), Image.Resampling.BILINEAR)
            signature = np.asarray(tile, dtype=float) / 255
            if name == "before":
                screen_templates[dom[side]] = signature
                observed[side] = dom[side]
            else:
                scores = {letter: 2*np.minimum(signature, ref).sum()/(signature.sum()+ref.sum())
                          for letter, ref in screen_templates.items()}
                best = max(scores, key=scores.get) if scores else None
                observed[side] = best if best and scores[best] > 0.8 else "unreadable"
        else:
            # Decode actual PNG ink at each edge, without borrowing the DOM
            # string or trusting the export payload for the glyph identity.
            decoded = [c for c in letters if np.array_equal(mask, glyph(c, round(guide["fontPx"]*sy), guide["rgb"]))]
            observed[side] = decoded[0] if len(decoded) == 1 else "unreadable"
    expected = dict(zip(sides, ("R","A","L","P") if rotated else letters))
    if name != "download" and dom != expected:
        errors.append(f"{name}: DOM {dom}, expected {expected}")
    if observed != expected:
        errors.append(f"{name}: observed {observed}, expected {expected}")
    report[name] = {"size":[w,h], "landmarks":landmarks, "expected":expected, "observed":observed}
    if dom:
        report[name]["dom"] = dom

report["errors"] = errors
(root / "rotation.json").write_text(json.dumps(report, indent=2) + "\n")
assert not errors, "; ".join(errors)
