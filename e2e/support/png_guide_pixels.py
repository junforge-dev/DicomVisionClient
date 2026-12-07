"""Independent pixel oracle: screen guide ink and DOM geometry vs four downloaded PNGs."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

root = Path(sys.argv[1])
data = json.loads((root / "evidence.json").read_text())
shown = data["shown"]
read = lambda name: np.array(Image.open(root / (name + ".png")).convert("RGB"), dtype=np.int16)
screen, both, direction, scale, neither, hidden = map(read, ("screen", "both", "direction", "scale", "neither", "hidden"))
height, width = both.shape[:2]
css = np.array(shown["size"])
factor = np.array([width, height]) / css
results = {"size": [width, height], "screenCSS": list(css), "factor": factor.tolist(), "directions": [], "marks": []}
errors = []


def check(ok, why):
    if not ok:
        errors.append(why)


def clip(ref, image, pad=0):
    x, y, w, h = ref["rect"]
    rat = np.array([image.shape[1], image.shape[0]]) / css
    x0, y0 = np.maximum(0, np.floor((np.array([x, y])-pad)*rat)).astype(int)
    x1, y1 = np.ceil((np.array([x+w, y+h])+pad)*rat).astype(int)
    return (slice(y0, y1), slice(x0, x1))


def region(refs, pad):
    out = np.zeros((height, width), dtype=bool)
    for ref in refs:
        out[clip(ref, both, pad)] = True
    return out


def ink(ref, image, pad=0):
    roi = image[clip(ref, image, pad)]
    # Synthetic field is neutral. The view's actual computed guide color is the reference.
    return np.max(np.abs(roi - ref["rgb"]), axis=2) <= 52


def trimmed(mask):
    ys, xs = np.nonzero(mask)
    assert xs.size, "missing colored guide ink"
    return mask[ys.min():ys.max()+1, xs.min():xs.max()+1]


def signature(mask):
    tile = Image.fromarray(trimmed(mask).astype(np.uint8)*255)
    return np.asarray(tile.resize((48, 48), Image.Resampling.BILINEAR), dtype=float) / 255


def similarity(a, b):
    return 2 * np.minimum(a, b).sum() / (a.sum() + b.sum())


def expected_glyph(ref):
    # Chrome uses the UI font; the PNG uses Pillow's bundled ASCII face. Render
    # the DOM string at its measured size rather than using one font as the other.
    font = ImageFont.load_default(size=round(ref["fontPx"]*factor[1]))
    tile = Image.new("RGB", (256, 96))
    ImageDraw.Draw(tile).text((8, 8), ref["text"], font=font, fill=tuple(ref["rgb"]))
    pixels = np.asarray(tile, dtype=np.int16)
    return trimmed(np.abs(pixels-ref["rgb"]).max(axis=2) <= 52)


def changed(a, b):
    return np.any(a != b, axis=2)


directions = shown["directions"]
ruler = shown["scale"]
dg = region(directions, 8)
sg = region([ruler["label"], *ruler["marks"]], 7)
diff_d, diff_s = changed(direction, neither), changed(scale, neither)
checks = {"direction_changed": int(diff_d.sum()), "scale_changed": int(diff_s.sum()),
          "direction_outside": int((diff_d & ~dg).sum()), "scale_outside": int((diff_s & ~sg).sum()),
          "both_vs_direction_outside_scale": int((changed(both, direction) & ~sg).sum()),
          "both_vs_scale_outside_direction": int((changed(both, scale) & ~dg).sum()),
          "hidden_vs_direction": int(changed(hidden, direction).sum())}
results["isolation"] = checks
for k, n in checks.items():
    check(n > 0 if k.endswith("changed") else n == 0, f"{k}: {n}")
rgba = Image.open(root / "both.png").convert("RGBA")
check(hashlib.sha256(rgba.tobytes()).hexdigest() == data["actions"][0]["previewRGBA"], "decoded preview != download")

# Compare the real screen glyphs for reference, and verify the PNG face exactly
# in its own right. CSS and Pillow use different fonts.
patterns = {ref["text"]: signature(ink(ref, screen)) for ref in directions}
for ref in directions:
    mask = ink(ref, direction, 7)
    exact = np.array_equal(trimmed(mask), expected_glyph(ref))
    pattern = signature(mask)
    scores = {key: round(similarity(pattern, p), 4) for key, p in patterns.items()}
    sl = clip(ref, direction, 7)
    ys, xs = np.nonzero(mask)
    center = (np.array([xs.min()+xs.max()+1, ys.min()+ys.max()+1])/2+[sl[1].start, sl[0].start])/factor
    offset = center - (np.array(ref["rect"][:2])+np.array(ref["rect"][2:])/2)
    closest_color = np.abs(direction[sl] - ref["rgb"]).max(axis=2).min()
    results["directions"].append(dict(text=ref["text"], exact_png_glyph=exact, rgb=ref["rgb"], delta_rgb=int(closest_color),
                                      center_offset_css=offset.tolist(), screen_shape_scores=scores))
    check(exact, f"direction glyph != expected PNG font for {ref['text']}")
    check(np.array_equal(trimmed(ink(ref,both,7)),expected_glyph(ref)), f"combined direction missing: {ref['text']}")
    check(not ink(ref, neither, 4).any() and not ink(ref, scale, 4).any(), f"disabled {ref['text']} still visible")
    check(np.max(np.abs(offset)) <= 5, f"direction position {offset}")
    check(closest_color <= 10, f"direction color: {closest_color}")

# Baseline plus 11 ticks: measure ends and tops from colored pixels, separately
# from the posted rectangles. For ticks exclude the horizontal baseline.
baseline, *ticks = ruler["marks"]
color = baseline["rgb"]
green = np.max(np.abs(scale - color), axis=2) <= 16
for i, ref in enumerate([baseline, *ticks]):
    x, y, w, h = ref["rect"]
    x0, y0, x1, y1 = np.r_[np.array([x,y])*factor, np.array([x+w,y+h])*factor]
    if i:
        midx = round((x0+x1)/2)
        ly = max(0, int(y0-3*factor[1]))
        hy = int(baseline["rect"][1]*factor[1])-1
        lx, hx = midx-max(2,round(2*factor[0])), midx+max(2,round(2*factor[0]))+1
        yy, xx = np.nonzero(green[ly:hy,lx:hx])
        check(bool(xx.size), f"tick {i} missing")
        if not xx.size:
            continue
        actual_top, actual_x = int(ly+yy.min()), float(lx+(xx.min()+xx.max()+1)/2)
        delta = [abs(actual_top-y0), abs(actual_x-(x0+x1)/2)]
        results["marks"].append(dict(index=i-1,actual_top=actual_top,actual_center_x=actual_x,error_px=delta))
        check(max(delta) <= 2.1*max(factor), f"tick {i}: {delta}")
    else:
        minx, maxx = max(0,int(x0)-6), min(width,int(x1)+7)
        rows = np.arange(int(y0)-3,int(y1)+4)
        row = int(rows[np.argmax([green[j,minx:maxx].sum() for j in rows])])
        xs = np.flatnonzero(green[row,minx:maxx])+minx
        assert len(xs), "missing horizontal scale"
        actual = [int(xs.min()),row,int(xs.max()+1)]
        results["baseline"] = dict(expected=[x0,y0,x1],actual=actual,color=color,length=int(xs.max()-xs.min()+1),
                                   continuity=round(float(len(xs)/(xs.max()-xs.min()+1)),4))
        check(abs(actual[0]-x0)<=3*factor[0] and abs(actual[2]-x1)<=3*factor[0]
              and y0-2<=row<=y1+2 and len(xs)/(xs.max()-xs.min()+1)>.97, f"baseline {actual}")

label = ruler["label"]
# Only the centered text occupies the label's row. Exclude the first tick below it.
screen_label = signature(ink(label,screen))
export_label = signature(ink(label,scale,1))
label_score = similarity(screen_label,export_label)
exact = np.array_equal(trimmed(ink(label,scale,1)), expected_glyph(label))
results["scale_label"] = dict(text=label["text"],screen_shape_score=round(label_score,4),exact_png_glyph=exact)
check(exact, "scale label glyph != expected PNG font")
check(np.array_equal(trimmed(ink(label,both,1)),expected_glyph(label)), "combined scale label missing")
for ref in ruler["marks"]:
    check(ink(ref,screen,1).any(), "no screen reference ink at expected scale mark")
    check(ink(ref,both,1).any(), "combined PNG missing scale mark")
for img in (neither, direction, hidden):
    check(not (np.max(np.abs(img - color),axis=2)[sg] <= 16).any(), "disabled/hidden scale ink present")
truth = data.get("zoomTruth")
if truth:
    # End tick center to end tick center avoids inclusive line caps. Also
    # measure the actual CT, not just its annotation or the posted transform:
    # fixture marker centers are 49 source pixels apart along X, spaced 1 mm.
    ruler_span = (results["marks"][-1]["actual_center_x"]-results["marks"][0]["actual_center_x"])/factor[0]
    centers = []
    for lo, hi in ((.1,.5),(.5,.9)):
        x0,x1,y0,y1=int(width*lo),int(width*hi),int(height*.16),int(height*.84)
        tile = neither[y0:y1,x0:x1]
        mask = (tile[:,:,0]>=230) & (tile[:,:,0]==tile[:,:,1]) & (tile[:,:,0]==tile[:,:,2])
        ys,xs = np.nonzero(mask)
        assert len(xs)>4, "missing CT zoom landmark"
        centers.append(float(x0+(xs.min()+xs.max()+1)/2))
    span=(centers[1]-centers[0])/factor[0]
    results["zoom"] = dict(expected=truth["expected"],observed_ct_zoom=span/49,ct_span_css=span,
                           expected_ct_span=49*truth["expected"],ruler_span_css=ruler_span,
                           expected_ruler_span=truth["expectedRulerPx"])
    check(abs(span-49*truth["expected"])<=1.6, "actual CT is not at the expected zoom")
    check(abs(ruler_span-truth["expectedRulerPx"])<=1.1, "actual ruler != physical distance at expected zoom")
results["errors"] = errors
(root / "raster.json").write_text(json.dumps(results,indent=2,default=lambda x: x.item())+"\n")
assert not errors, "; ".join(errors)

