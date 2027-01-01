---
"@ifc-lite/data": patch
"@ifc-lite/geo": minor
"@ifc-lite/sdk": patch
"@ifc-lite/cli": minor
---

Correct the bundled coordinate definitions for affected systems, including Finland KKJ, Israel 1993, Hong Kong 1980 and offline Dutch RD. The data lookup format is unchanged.

Check earlier files if you picked a place on the IFClite map or used `georef fix` to write the site position. Pick the place again and save, or enter surveyed coordinates. Leave coordinates supplied by the author or surveyor alone.

In `@ifc-lite/geo`, `datumShift` can now report `helmert-approximation` for regional substitutes and `grid-unavailable` when the shift cannot be verified offline. Neither status by itself proves that a grid is missing. Check for a null result from `resolveCrs` and `resolveProjection` for EPSG:2000 and EPSG:9311. Their required operations are unsupported.

The CLI can now withhold a derived site position that earlier versions wrote automatically. Check the coordinates before using `georef fix --accept-approximate-datum`. That option cannot enable unsupported operations. The SDK continues to report `unavailable` for unresolved systems and to require explicit consent for approximate derivations. Its existing refusal and opt-in rules are unchanged.
