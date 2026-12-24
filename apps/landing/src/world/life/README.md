# Life at rest

A stop at rest is one finished picture, often a path-traced still. What moves there lies in a layer over it, so the
picture keeps its quality and the level is not drawn again.

- A level returns `life` with a small scene in its own units (`types.ts`). `layer.ts` draws it with the level's camera.
- Every material comes from `overlay()` or `sheet()` in `overlay.ts` and writes `rgb` = scene-linear light to add and
  `a` = share of the picture that stays. `(0, 0, 0, 1)` changes nothing, `(0, 0, 0, 0.4)` is a shadow, `(colour, 0)`
  covers. `ALIVE` applies that in light, before the tone curve, to still and live picture alike.
- Depth is not tested for you: `if (behindPicture()) discard;` hides what stands behind the picture.
- `behindPicture` also hides what lies on or under a drawn surface. For wakes and mirror images on water use
  `if (onLand(level)) discard;` instead.
- `behindHeadline()` is 1 where the page writes its white headline. Turn bright, moving things down there.
- `placeAt(depthHere())` is the place the picture shows at a pixel, in level units. Outside the building there is none:
  check `nothingAt`.
- `clock.ts` runs time: at most 30 pictures a second, a soft halt 20 seconds after the last input, none under reduced
  motion. Make the scene look right at any `time`, also at 0, because that is the one reduced motion shows.
- `strength` is 0 while a neighbour is in the picture: until t = -0.065 on the way in, from 0.3 on the way out. Scale
  everything by it.

Maps under `public/world/life/` come from the Blender scripts in `bake/`: shares of the light in the still, per lamp.
They are made for the wide rest pose and found again by depth. An upright screen sees places outside that picture, so
check `restUv` against 0..1 there. If its pose is also turned, as at the storey, do without the map. When a still,
its camera or its sun changes, its map must be made again: `pack.py SOURCE_DIR city`, and so on for the other stops.
