---
"@ifc-lite/wasm": major
---

LandXML cross-section parsing now refuses a few inputs it used to load with missing data, so some files that loaded before now throw from `parseLandXmlSourceBytes` and friends (streamed import included):

- **Breaking:** a `<CrossSectSurf>` whose `name` is blank is now refused like one with no `name`.
- **Breaking:** a `<CrossSectPnt>` with no coordinates now needs a `pntRef` that isn't blank. A blank `pntRef=""` used to produce a point with neither.
- **Breaking:** `<CrossSectPnt>` text now counts as empty only when it contains nothing but XML (ASCII) whitespace, which is the same rule its coordinates are split by. A lone `&#xA0;` is now refused as a non-numeric coordinate. Before, it was read as no coordinates.

Other LandXML fixes that change output without refusing anything:

- A `<Surface>` with more than one `<Definition>` (the schema allows up to three) now loads as an unsupported, unrendered surface with a warning. It keeps the first `Definition`'s attributes and every TIN definition's points and faces. Before, the last `Definition` decided its type and attributes, so for example a TIN followed by a GRID definition came out as a GRID. This also means a GRID followed by a TIN definition, which used to render as that TIN, is no longer drawn. The file's other surfaces are unaffected.
- A `Boundary`, `Breakline` or `Contour` now takes its `kind` only from its own subtype attribute (`bndType`, `brkType` or `contType`). A stray `bndType` on a `Breakline` no longer replaces its `brkType`, which used to make a faceless TIN reject a standard breakline.
- Surface, `Definition`, plan-feature, parcel and pipe-network properties now keep attributes whose names merely start with `xmlns` (such as `xmlnsTag`). Only real `xmlns` / `xmlns:*` namespace declarations are dropped.
- Clockwise arc sweeps are now computed from their own angle difference. A very short clockwise arc no longer loses precision or collapses to zero, a counter-clockwise sweep stays below one full turn, and a zero sweep keeps its rotation's sign.
