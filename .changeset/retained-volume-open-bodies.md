---
"@ifc-lite/cli": minor
---

`volumeM3` in the retained JSON report can now be `null` where a number stood.

For non-layer parts, `volumeM3` is `null` unless every edge is used once in each direction, counted on the placed corner coordinates as in the native comparison (missing faces, reversed faces, doubled or non-manifold edges, repeated-corner triangles, and two closed bodies in one part that touch along a whole edge report `null`). A product containing such a part also gets `null` (even where `main` stopped with `Nonfinite retained volume`), while its shape is still exported to OBJ. In mixed products, ordinary parts are checked one by one and wall-layer bands keep their own pre-cut `cappedVolumeM3` and assembled product volume; empty products return `0`. Closed bodies turned completely inside out (same size as before), a doubled single triangle (keeps `0`), an inward shell lying outside another closed shell (an inward shell inside a body can be a real hollow; only one outside is wrong), and geometric self-intersections without a repeated edge keep the previous number (an intersection that also repeats an edge can lose its number).
