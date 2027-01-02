---
"@ifc-lite/data": patch
"@ifc-lite/geo": minor
"@ifc-lite/sdk": patch
"@ifc-lite/cli": minor
---

Correct the bundled coordinate definitions for affected systems, including Finland KKJ, Israel 1993, Hong Kong 1980 and offline Dutch RD. The data lookup format is unchanged.

Check earlier files if you picked a place on the IFClite map or used `georef fix` to write the site position. Pick the place again and save, or enter surveyed coordinates. Leave coordinates supplied by the author or surveyor alone.

In `@ifc-lite/geo`, `datumShift` can now report `helmert-approximation` for regional substitutes and `grid-unavailable` when the shift cannot be verified offline. Neither status by itself proves that a grid is missing. Check for a null result from `resolveCrs` and `resolveProjection` for EPSG:2000 and EPSG:9311. Their required operations are unsupported.

In `@ifc-lite/cli` and `@ifc-lite/sdk`, `georef fix` keeps existing behaviour for exact (`as-defined`) CRSs whose WKT (if any) declares supported axes: derived `IfcSite` coordinates are written when existing checker plausibility rules pass unchanged. WKT definitions declaring unsupported axis directions (such as west/south horizontal axes or downward vertical axes) are withheld from site derivation (non-overridable even with `--accept-approximate-datum`) regardless of datum-shift status, including `as-defined` explicit `TOWGS84` and `BOUNDCRS` definitions. For approximate-datum CRSs (`datumShift !== 'as-defined'`), `georef fix` additionally verifies the derived position against the effective CRS's catalogue area of use (with a `0.5°` border margin; out-of-area positions are non-overridable even with `--accept-approximate-datum`), and automatically derives and writes `IfcSite` coordinates with a clear warning (in CLI text, CLI JSON, and SDK results) when all of the following hold: existing plausibility checks and that catalogue area-of-use check pass, the known error (the larger of measured sample error and stated accuracy) is at most `5 m`, and the approximate CRS has a supported placement operation (no missing downloadable or required datum grid, no unmapped compound CRS such as `EPSG:5707`, and supported WKT axes). Otherwise, for approximate-datum CRSs (known error `> 5 m`, unknown accuracy, missing downloadable or required grid, `grid-unavailable` / unshifted datums such as `EPSG:6190`, `EPSG:7405`, and `EPSG:9920`, or unsupported approximate placement), `georef fix` withholds derived site coordinates (while still applying other independent ready fixes) unless `--accept-approximate-datum` is passed or `--allow-network` loads the grid. Refused CRSs (`EPSG:2000`, `EPSG:9311`) are never overridden even with `--accept-approximate-datum`.
