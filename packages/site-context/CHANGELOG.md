# @ifc-lite/site-context

## 0.3.0

### Minor Changes

- [#14486](https://github.com/LTplus-AG/ifc-lite/pull/14486) [`9c6427d`](https://github.com/LTplus-AG/ifc-lite/commit/9c6427dd344c02a4e045efe956a78f80b7e4ed33) Thanks [@louistrue](https://github.com/louistrue)! - Worldwide building footprints now stand in the right place for models in a national grid that needs a datum grid, such as RD New (EPSG:28992) or the British National Grid (EPSG:27700). Before, they were drawn with an approximate shift: about 170 m off in Amsterdam and 2 m in London. The viewer loads the datum grid, and refuses the layer with a reason when the grid is not available.
  
  `contextSnapshotFromFootprintIntermediate`, `createElevationGridSampler` and `readTerrainGround` take an optional CRS engine that can load the grid. Without one they refuse such a target instead of approximating it. `ifc-lite site-context --import-footprints` runs offline and refuses it too; use a UTM zone there.

- [#14364](https://github.com/LTplus-AG/ifc-lite/pull/14364) [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc) Thanks [@louistrue](https://github.com/louistrue)! - Share the bounded COG transport from `@ifc-lite/geodata-ch` and add schema-2 provider-neutral context snapshots, declarative worldwide provider planning (Swiss, 3DBAG, PLATEAU Japan, Copernicus DEM, footprints), dateline elevation mosaics, rights-gated frozen offline packages, corridor planning, solar shadow analysis, and geodetic control certification in `@ifc-lite/site-context`.

- [#14395](https://github.com/LTplus-AG/ifc-lite/pull/14395) [`63559ab`](https://github.com/LTplus-AG/ifc-lite/commit/63559abdc963bff346ec9a18fcc0542196c9c9f7) Thanks [@louistrue](https://github.com/louistrue)! - Add browser-direct worldwide terrain (`prepareTerrainTileSnapshot`, `readTerrainGround`, Planetary Computer Copernicus GLO-30 catalog fallback) and public Overture GeoParquet footprint (`readOvertureFootprints`) providers with bounded transfers, strict URL/redirect guards, and Esri World Imagery default-off attribution gating in the viewer.

### Patch Changes

- Updated dependencies [[`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc), [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a)]:
  - @ifc-lite/tiles3d@0.3.0
  - @ifc-lite/geodata-ch@0.4.0
  - @ifc-lite/geo@0.3.0

## 0.2.0

### Minor Changes

- [#13364](https://github.com/LTplus-AG/ifc-lite/pull/13364) [`7bc2e72`](https://github.com/LTplus-AG/ifc-lite/commit/7bc2e72e3808067106b77c618c66cf5ba7c5db8a) Thanks [@louistrue](https://github.com/louistrue)! - New `vegetation` site-context layer: VECTOR25 hedges and tree rows (`ch.swisstopo.vec25-heckenbaeume`, now `VECTOR_LAYERS.hedgesAndTrees` with `© swisstopo` attribution) as 1 m ribbons draped on the terrain. VECTOR25 records lines without width or species, so the ribbon width is a display width and nothing else is inferred; the layer states the data status (1998-2006) and builds at most 2 000 000 triangles, the buildings layer's default cap, reporting itself incomplete when it stops. `ifc-lite site-context --layers` accepts `vegetation`. `SiteContextGeodata.features` is optional; without it the layer reports an error issue. The viewer draws a vegetation layer it is given but does not offer it in the panel yet.

### Patch Changes

- [#13419](https://github.com/LTplus-AG/ifc-lite/pull/13419) [`f962255`](https://github.com/LTplus-AG/ifc-lite/commit/f9622553a354954641a91a927d02a0074b5cf328) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.
- Updated dependencies [[`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d), [`ea0511e`](https://github.com/LTplus-AG/ifc-lite/commit/ea0511e2ae73a48a6c8d48fd03a0492d60729048), [`fc7c990`](https://github.com/LTplus-AG/ifc-lite/commit/fc7c9901e9c83a29bfd1bc7a31ca03e66d088742), [`cd8ebfa`](https://github.com/LTplus-AG/ifc-lite/commit/cd8ebfa8ce4507a72f54adcef4dee75b2a8fe5b4), [`1a3a9ea`](https://github.com/LTplus-AG/ifc-lite/commit/1a3a9ea7ce071dd4793c12e5f76a6796b444e62f), [`094908d`](https://github.com/LTplus-AG/ifc-lite/commit/094908dddc57de5013dacdd1fdb1059bf252ddfd), [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382), [`7bc2e72`](https://github.com/LTplus-AG/ifc-lite/commit/7bc2e72e3808067106b77c618c66cf5ba7c5db8a)]:
  - @ifc-lite/geo@0.2.1
  - @ifc-lite/tiles3d@0.2.1
  - @ifc-lite/geodata-ch@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`40dd89f`](https://github.com/LTplus-AG/ifc-lite/commit/40dd89f534f021f5ebfa6dca0ede28274adf168a)]:
  - @ifc-lite/geo@0.2.0

## 0.1.0

### Minor Changes

- [#10480](https://github.com/LTplus-AG/ifc-lite/pull/10480) [`059dbfa`](https://github.com/LTplus-AG/ifc-lite/commit/059dbfaa246b52415b1a284b6ee282365207d7be) Thanks [@louistrue](https://github.com/louistrue)! - The site context's `buildings` layer: neighbouring swissBUILDINGS3D buildings around the site, read through `@ifc-lite/tiles3d`'s swisstopo preset (injectable `reader`, `fetch` and `cache` under the new `buildings` option), converted to the site frame, wound outward with flat normals, and split into `roof` and `wall` parts (`SiteContextMesh.parts`). Each building is an `IfcBuilding` feature with attributes in `IfcLite_SiteContextBuilding` (`BUILDING_SET`); the model's own building is marked `subject: true` by EGID or footprint overlap (`SUBJECT_MIN_OVERLAP`). Ids are unique (`building:egid:<EGID>`, with `:uuid:<UUID>` added where the tiles split one building into several objects), every object of the subject is marked and kept past the caps, and the height check covers the kept buildings only. Whole buildings touching the site are kept, capped with reported truncation. The GLB carries parts, the subject flag and layer provenance as optional format-1 extras, so older files still decode. `summarizeSiteContext` reports buildings. CLI: `--layers terrain,parcel,buildings`, `--subject-egid`, `--tile-requests`, a subject footprint from the model's element placements, an on-disk tile cache, and buildings in the JSON summary. The document states what H0 is (`originHeight`: the terrain height at the centre, or `null` with the reason when no terrain was read; H0 is then 0 as a frame offset), also in the GLB and the summary. The CLI's subject footprint for a model in another CRS (e.g. UTM) converts every corner to EPSG:2056 instead of adding offsets at the converted origin.

- [#10480](https://github.com/LTplus-AG/ifc-lite/pull/10480) [`059dbfa`](https://github.com/LTplus-AG/ifc-lite/commit/059dbfaa246b52415b1a284b6ee282365207d7be) Thanks [@louistrue](https://github.com/louistrue)! - New `@ifc-lite/site-context`: swissALTI3D terrain and the cadastral parcel around a georeferenced Swiss site as one document in a local frame stated in EPSG:2056 / EPSG:5728 (`buildSiteContext`), written and read back exactly as a self-describing GLB (`encodeSiteContextGlb` / `decodeSiteContextGlb`), with attribution, issues and completeness per layer. New CLI command `ifc-lite site-context <model.ifc> --radius M --out context.glb [--json]` takes the centre from the model's map conversion (or `--centre E,N` / `--egrid CH…`), caches responses on disk and supports `--offline`. Every request goes through `swisstopoOnlyFetch` (also exported with `isAllowedSwisstopoUrl`, `SiteContextHostRefused` and `SWISSTOPO_HOSTS`): only swisstopo hosts, https, no redirects. A map unit that reads as metres is reported as assumed, because an unreadable `MapUnit` reads the same.

### Patch Changes

- Updated dependencies [[`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`f78f7e0`](https://github.com/LTplus-AG/ifc-lite/commit/f78f7e0b7a346981030ad5a1d7b7c951fb0e1c27), [`cec09a0`](https://github.com/LTplus-AG/ifc-lite/commit/cec09a0d99e5c098b6c8cb07f3fe10aad9945758)]:
  - @ifc-lite/geo@0.1.0
  - @ifc-lite/geodata-ch@0.2.0
  - @ifc-lite/tiles3d@0.2.0
