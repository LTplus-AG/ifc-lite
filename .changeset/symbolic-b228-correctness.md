---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

2D symbols: a trimmed circle whose trims span a full turn against its sense (`0..360` with `SenseAgreement = .F.`) is drawn as the whole circle instead of a two-point chord, also in degree-unit files whose conversion factor is correctly rounded to six or more significant digits, and trims more than one turn apart end at their own angle. A trim whose Cartesian point is missing, refused or at the centre drops the arc instead of drawing a made-up one. Text in an `IfcDraughtingPreDefinedColour` is drawn in that colour instead of near-black, and the components of an `IfcColourRgb` on text are limited to 0..1; the symbol data the server returns carries the same colours. Text with a refused extent, or a glyph height that is negative or out of range, is not drawn; an out-of-range height made the cached symbols unreadable. A symbol whose representation context or world coordinate system is refused for an unrepresentable number is not drawn, like one with a refused placement. A fill on a type with several representation maps no longer claims a direct geometry item id.
