---
"@ifc-lite/wasm": major
---

LandXML surface and cross-section parsing now refuses a few inputs it used to load with wrong or missing data. Some files that loaded before now throw:

- **Breaking:** a `<Surface>` with more than one `<Definition>` now fails the whole LandXML load (`parseLandXmlSourceBytes` and friends, streamed import included). Before, the second one replaced the first's `surfType` and attributes but kept the first's points and faces, so a rendered TIN could come out as a preserved GRID with the wrong properties.
- **Breaking:** a `<CrossSectSurf>` whose `name` is blank is now refused like one with no `name`.
- **Breaking:** a `<CrossSectPnt>` with no coordinates now needs a `pntRef` that isn't blank. A blank `pntRef=""` used to produce a point with neither.
- **Breaking:** `<CrossSectPnt>` text now counts as empty only when it contains nothing but XML (ASCII) whitespace, which is the same rule its coordinates are split by. A lone `&#xA0;` is now refused as a non-numeric coordinate. Before, it was read as no coordinates.
- A `Boundary`, `Breakline` or `Contour` now takes its `kind` only from its own subtype attribute (`bndType`, `brkType` or `contType`). A stray `bndType` on a `Breakline` no longer replaces its `brkType`, which used to make a faceless TIN reject a standard breakline.
- Surface and `Definition` properties now keep attributes whose names merely start with `xmlns` (such as `xmlnsTag`). Only real `xmlns` / `xmlns:*` namespace declarations are dropped.
- Clockwise arc sweeps are now computed from their own angle difference. A very short clockwise arc no longer loses precision or collapses to zero, and a counter-clockwise sweep stays below one full turn.
