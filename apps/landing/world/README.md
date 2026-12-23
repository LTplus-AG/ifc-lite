# The landing world

ifclite.dev is one endless zoom: ten places, each inside the one before, and the first inside the last. It runs
live in WebGL. The building is a real IFC file written by `@ifc-lite/create` and tessellated by our own kernel;
light is path-traced in Blender Cycles and baked, so the page only has to look things up.

| # | Stop | IFC | Rest frame (height) | Light |
|---|------|-----|-----------|-------|
| 0 | site | `IfcSite` | 11 km, Swiss Alps and a lake, real terrain | night into dawn |
| 1 | city | `IfcFacility` | 400 m, a real quarter from the air | morning |
| 2 | building | `IfcBuilding` | 42 m, the terraced building | early afternoon, sun from `anchors.json` |
| 3 | storey | `IfcBuildingStorey` | 31 m, storey OG2 cut open like a section | same |
| 4 | space | `IfcSpace` | 3.7 m, the corner room, eye level | same sun through the glazing |
| 5 | node | `IfcElementAssembly` | 0.6 m, steel beam to column | same, softened |
| 6 | bolt | `IfcMechanicalFastener` | 7 cm, one M20 8.8 bolt head | same, macro |
| 7 | mesh | `IfcTriangulatedFaceSet` | 7 mm, metal resolves into triangles | fades to studio dark |
| 8 | point | `IfcCartesianPoint` | 0.7 mm, one vertex and its line in the STEP file | dark, ink glow |
| 9 | bits | `IfcProject` | 0.6 µm, the columnar store, a city of bits | night; a bit's lit face is stop 0 |

## Contract

- `anchors.json` is the only source for positions, sun and the building grid. Blender scripts and the page both read it.
- `src/world/journey.ts` is the route. A level owner tunes only their own stop.
- A level is `src/world/levels/<id>/index.ts` exporting `load: LoadLevel` (`src/world/contract.ts`). Nothing else is shared
  between levels. A level never starts its own animation loop, never touches the camera and never reads scroll.
- Level space is Y up, origin at the level's focus, one unit is `unit` metres. IFC (x, y, z) becomes (x, z, -y).
- Files go to `public/world/<id>/`. Sources and scripts go to `world/<id>/` or `world/blender/<id>.py`, and can rebuild the files.

## Handovers

Zooming in shows more of the same thing, never another thing. While one level fades into the next, both stand in the same place
with the same camera, so whatever both of them draw must be the same: place, size, turn, light and what lies around it.
The inner level is right and the outer one follows it, except where the outer one shows surveyed ground (site and city): there
the drawn part follows the real one.

One source for both: `blender/building_room.py` puts the corner room of `space_props.py` and `space_shell.py` into the house of stops 2
and 3, and the storey lays the view of that room over its own garden before the room appears (`levels/storey/outside.ts`).
What is invented on our plot, garden, quay, trees and boats, comes from one list of places for city and building: `city/plot.py`.

`tools/handovers.mjs` photographs every crossfade, there and back, with both levels, the outer one alone and the inner one alone.
`tools/handovers.py` measures the places listed in `tools/handovers.json` (shift in pixels, size, turn, colour distance) and lays
the pictures side by side:

```sh
pnpm dev --port 5181 &
CDP_URL=http://localhost:9222 node world/tools/handovers.mjs /tmp/handovers all wide,phone
uv run --with numpy --with opencv-python-headless python world/tools/handovers.py /tmp/handovers
```

`CDP_URL` is a running browser with a graphics card. This is no test in CI, which has none: run it after a change to a level, its
light or its model, and look at the pictures too. A place that is meant to differ has its own `limits` and a `note` that says why.

## Assets

- GLB, quantised and meshopt-compressed (`EXT_meshopt_compression`). UV set 0 is the surface, UV set 1 is the lightmap.
- Lightmaps hold incoming light without surface colour, sRGB-encoded in WebP or AVIF, with the scale to undo it in the
  material's `extras.lightMapIntensity`. Name them `<object>-lm.webp`. A `-s` suffix is the half-size variant for phones.
- `plate.avif` (2560x1440) is a finished still at the exact rest pose (path-traced; for site and city drawn by the live level itself), plus `plate-s.avif` (1280 wide). It is the poster,
  the fallback without WebGL and under reduced motion, and what the live picture resolves to when the visitor rests.
- Budget per stop on the wire: 2.5 MB for stops 0 to 2, 1.6 MB for the rest, half that for the phone variant. Draw calls
  under 120, triangles under 600 k on screen.
- Third-party material is CC0 or Swiss open government data, listed with source and licence in `CREDITS.md`.

## Look

Photographic, not computer-generated: believable exposure, soft contrast, real materials with wear, haze with distance. No neon,
no glow for its own sake, no glitch effects, no lens flares. The one accent is the brand red, used on one thing at a time.
