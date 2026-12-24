# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Measures what `handovers.mjs` photographed: is a thing the same thing in both levels?

    uv run --with numpy --with opencv-python-headless python world/tools/handovers.py OUT_DIR

For every place named in handovers.json: how far apart the two levels show it (pixels), how much larger and further turned the
inner one, and the colour distance dE (CIE Lab: 1 can hardly be seen, 5 is seen, 20 is another thing). "NOT THE SAME" means that
no shift, turn or size lays one over the other. Of a place with "only": "colour" the inner level shows more things, so only its
colour counts. For every handover: how far the way back differs from the way there, of 255.
Writes OUT_DIR/<handover>.jpg: rows both, outer, inner. Exit code 1 when a place is further off than its limits.
"""
import glob
import json
import os
import sys

import cv2
import numpy as np

# As far apart as two levels may be before somebody watching for it sees it.
LIMITS = {"apart": 4.0, "size": 0.015, "turn": 0.5, "colour": 6.0}


def by_corners(pair, window, middle):
    """Shift, size and turn from points found in both pictures; None when there are too few."""
    clahe = cv2.createCLAHE(3, (8, 8))
    mask = np.zeros(pair[0].shape[:2], np.uint8)
    mask[window] = 255
    sift = cv2.SIFT_create(6000, contrastThreshold=0.01)
    (ka, da), (kb, db) = (sift.detectAndCompute(clahe.apply(cv2.cvtColor(p, cv2.COLOR_BGR2GRAY)), mask) for p in pair)
    if da is None or db is None or min(len(ka), len(kb)) < 9:
        return None
    found = [m[0] for m in cv2.BFMatcher().knnMatch(da, db, k=2) if len(m) == 2 and m[0].distance < 0.8 * m[1].distance]
    if len(found) < 9:
        return None
    a, b = np.float32([ka[m.queryIdx].pt for m in found]), np.float32([kb[m.trainIdx].pt for m in found])
    fit, kept = cv2.estimateAffinePartial2D(a, b, ransacReprojThreshold=2.5)
    # Points that only look alike give a fit too, but a wild one.
    if fit is None or kept.sum() < 9 or not 0.7 < np.hypot(fit[0, 0], fit[1, 0]) < 1.4:
        return None
    shift = fit @ np.array([*middle, 1]) - middle
    return np.hypot(*shift), np.hypot(fit[0, 0], fit[1, 0]), np.degrees(np.arctan2(fit[1, 0], fit[0, 0]))


def by_shading(pair, window):
    """The same for things without corners: slides one window over the other until their shading agrees."""
    a, b = (cv2.GaussianBlur(cv2.cvtColor(p, cv2.COLOR_BGR2GRAY), (0, 0), 2)[window].astype(np.float32) for p in pair)
    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-6)
    try:
        agrees, fit = cv2.findTransformECC(a, b, np.eye(2, 3, dtype=np.float32), cv2.MOTION_AFFINE, criteria, None, 5)
    except cv2.error:  # nothing in the window that could be laid over anything
        return None
    middle = np.array([a.shape[1] / 2, a.shape[0] / 2])
    shift = fit @ np.array([*middle, 1]) - middle
    size = np.sqrt(abs(np.linalg.det(fit[:, :2])))
    if agrees < 0.8 or np.hypot(*shift) > 40 or not 0.7 < size < 1.4:
        return None
    turn = np.degrees(np.arctan2(fit[1, 0] - fit[0, 1], fit[0, 0] + fit[1, 1]))
    return np.hypot(*shift), size, turn


def colour(pair, window):
    lab = [cv2.cvtColor(p[window].reshape(-1, 3).mean(0).reshape(1, 1, 3).astype(np.float32) / 255, cv2.COLOR_BGR2LAB)[0, 0] for p in pair]
    return float(np.linalg.norm(lab[0] - lab[1]))


def measure(folder, place):
    """One place at the moment nearest to the one it asks for. Prints a line, returns whether it is within the limits."""
    files = glob.glob(f"{folder}/outer_*.png")
    outer = min(files, key=lambda f: abs(float(f[-9:-4]) - place["at"]))
    pair = [cv2.imread(f) for f in (outer, outer.replace("outer_", "inner_"))]
    h, w = pair[0].shape[:2]
    x, y, half_x, half_y = place["window"]  # as shares of the picture's width and height, the halves of its height
    middle = np.array([x * w, y * h])
    x0, y0 = (int(max(0, m - half * h)) for m, half in zip(middle, (half_x, half_y)))
    window = (slice(y0, int(middle[1] + half_y * h)), slice(x0, int(middle[0] + half_x * h)))
    place_too = place.get("only") != "colour"
    fit = place_too and (by_corners(pair, window, middle) or by_shading(pair, window))
    distance = colour(pair, window)
    limits = {**LIMITS, **place.get("limits", {})}
    good = distance <= limits["colour"]
    if fit:
        apart, size, turn = fit
        good &= apart <= limits["apart"] and abs(size - 1) <= limits["size"] and abs(turn) <= limits["turn"]
        said = f"{apart:5.1f} px  size {size:.3f}  turn {turn:+.2f}"
    elif place_too:
        good, said = False, "NOT THE SAME                    "
    else:
        said = " " * 33
    note = f"  ({place['note']})" if "note" in place else ""
    print(f"  {'  ' if good else '! '}{place['name']:24} {outer[-9:-4]}  {said}  dE {distance:4.1f}{note}")
    return good


def strip(folder):
    rows = []
    for kind in ("both", "outer", "inner"):
        row = []
        for file in sorted(glob.glob(f"{folder}/{kind}_*.png")):
            picture = cv2.imread(file)
            picture = cv2.resize(picture, (round(picture.shape[1] * 300 / picture.shape[0]), 300), interpolation=cv2.INTER_AREA)
            for tone, thick in ((0, 3), (255, 1)):
                cv2.putText(picture, f"{kind} {file[-9:-4]}", (8, 20), 0, 0.5, (tone,) * 3, thick)
            row.append(picture)
        rows.append(np.hstack(row))
    cv2.imwrite(f"{folder}.jpg", np.vstack(rows))


def main():
    places = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "handovers.json")))
    folders = sorted(f.rstrip("/") for f in glob.glob(f"{sys.argv[1]}/*-*-*/"))
    if not folders:
        sys.exit("no handovers there: run handovers.mjs first")
    good = True
    for folder in folders:
        name = os.path.basename(folder)
        strip(folder)
        back = [np.abs(cv2.imread(f).astype(int) - cv2.imread(f.replace("back_", "both_"))).mean() for f in glob.glob(f"{folder}/back_*.png")]
        print(f"{name}: there and back {max(back):.1f}")
        for place in places.get(name, []):
            good &= measure(folder, place)
    sys.exit(0 if good else 1)


main()
