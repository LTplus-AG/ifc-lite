# @ifc-lite/geodata-ch

## 0.4.2

### Patch Changes

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.

## 0.4.1

### Patch Changes

- [#14510](https://github.com/LTplus-AG/ifc-lite/pull/14510) [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c) Thanks [@louistrue](https://github.com/louistrue)! - Send requests with a browser's own `fetch`, whether it is the default or passed as an option. The browser rejected the call with "Illegal invocation" before.

## 0.4.0

### Minor Changes

- [#14364](https://github.com/LTplus-AG/ifc-lite/pull/14364) [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc) Thanks [@louistrue](https://github.com/louistrue)! - Share the bounded COG transport from `@ifc-lite/geodata-ch` and add schema-2 provider-neutral context snapshots, declarative worldwide provider planning (Swiss, 3DBAG, PLATEAU Japan, Copernicus DEM, footprints), dateline elevation mosaics, rights-gated frozen offline packages, corridor planning, solar shadow analysis, and geodetic control certification in `@ifc-lite/site-context`.

## 0.3.0

### Minor Changes

- [#13359](https://github.com/LTplus-AG/ifc-lite/pull/13359) [`fc7c990`](https://github.com/LTplus-AG/ifc-lite/commit/fc7c9901e9c83a29bfd1bc7a31ca03e66d088742) Thanks [@louistrue](https://github.com/louistrue)! - `mapLayers()` now also describes the MeteoSwiss hail hazard maps (hailstone size for 10, 20, 50 and 100-year return periods) and the FOEN flood statistics stations, each as WMTS and WMS in EPSG:2056 with its attribution.

- [#13358](https://github.com/LTplus-AG/ifc-lite/pull/13358) [`094908d`](https://github.com/LTplus-AG/ifc-lite/commit/094908dddc57de5013dacdd1fdb1059bf252ddfd) Thanks [@louistrue](https://github.com/louistrue)! - New `zurichZoningAtPoint(x, y)`: the land-use zones and noise sensitivity levels at a point in the canton of Zurich, from the canton's ÖREB cadastre WFS, with only the limits the municipality recorded. Features that cannot be tested against the point are counted in `untestedFeatures`, and a truncated WFS answer throws.

- [#13364](https://github.com/LTplus-AG/ifc-lite/pull/13364) [`7bc2e72`](https://github.com/LTplus-AG/ifc-lite/commit/7bc2e72e3808067106b77c618c66cf5ba7c5db8a) Thanks [@louistrue](https://github.com/louistrue)! - New `vegetation` site-context layer: VECTOR25 hedges and tree rows (`ch.swisstopo.vec25-heckenbaeume`, now `VECTOR_LAYERS.hedgesAndTrees` with `© swisstopo` attribution) as 1 m ribbons draped on the terrain. VECTOR25 records lines without width or species, so the ribbon width is a display width and nothing else is inferred; the layer states the data status (1998-2006) and builds at most 2 000 000 triangles, the buildings layer's default cap, reporting itself incomplete when it stops. `ifc-lite site-context --layers` accepts `vegetation`. `SiteContextGeodata.features` is optional; without it the layer reports an error issue. The viewer draws a vegetation layer it is given but does not offer it in the panel yet.

### Patch Changes

- [#13481](https://github.com/LTplus-AG/ifc-lite/pull/13481) [`ea0511e`](https://github.com/LTplus-AG/ifc-lite/commit/ea0511e2ae73a48a6c8d48fd03a0492d60729048) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal constants, helpers and test types that nothing outside their module uses, and delete the unused `mapLayer` helper. The public API surface is unchanged.

- [#13429](https://github.com/LTplus-AG/ifc-lite/pull/13429) [`cd8ebfa`](https://github.com/LTplus-AG/ifc-lite/commit/cd8ebfa8ce4507a72f54adcef4dee75b2a8fe5b4) Thanks [@louistrue](https://github.com/louistrue)! - Clipping vector features to a polygon now counts a polygon vertex lying on a feature's edge as touching, the same as a feature vertex on the polygon's edge. Before, the exact orientation test could miss it at LV95 magnitudes and drop the feature.

- [#13427](https://github.com/LTplus-AG/ifc-lite/pull/13427) [`1a3a9ea`](https://github.com/LTplus-AG/ifc-lite/commit/1a3a9ea7ce071dd4793c12e5f76a6796b444e62f) Thanks [@louistrue](https://github.com/louistrue)! - `elevationGrid` places overview samples where swissALTI3D took them. Its overviews keep the upper-left source pixel of each block, but were read as if sampled at the overview pixel's centre, which shifted every grid served from an overview (1 m from the 0.5 m product, 4 m and coarser from the 2 m product) by half a source pixel on each axis. On steep ground near Bern that was 1.6 m. Grids read at full resolution are unchanged.

## 0.2.0

### Minor Changes

- [#10391](https://github.com/LTplus-AG/ifc-lite/pull/10391) [`f78f7e0`](https://github.com/LTplus-AG/ifc-lite/commit/f78f7e0b7a346981030ad5a1d7b7c951fb0e1c27) Thanks [@louistrue](https://github.com/louistrue)! - New package `@ifc-lite/geodata-ch`: a typed, headless client for Swiss federal geodata as site context in LV95 (EPSG:2056). It covers address search and parcels by EGRID or point. Terrain comes as swissALTI3D elevation grids read from the Cloud Optimized GeoTIFF tiles by range request, with the tile mosaic and overviews handled and heights in LN02 (EPSG:5728). It also offers swissBUILDINGS3D 3.0 tile discovery, swissTLM3D and register features in a box, polygon or multipolygon (cell splitting past the 200-feature cap), ÖREB extract URLs, and WMTS/WMS layer descriptors. Each result carries the dataset's required attribution. `fetch` is injectable, and the client has a cache hook, per-host rate limiting, a per-request timeout (`timeoutMs`, default 30 s, typed `HttpTimeoutError`) and retries with backoff that honour `Retry-After` as seconds or an HTTP-date.
  
  Inputs and results are explicit about what they are. Every entry point that takes coordinates throws on values outside LV95 and says when the arguments look swapped, instead of returning an empty result. `features()` returns what it collected when `maxRequests` runs out, with `requestLimitReached`, `unqueriedCells` and an overall `truncated` flag, and falls back to a bounding-box query with client-side clipping (`bboxFallbackCells`) for polygons too long for a GET URL. `ElevationGrid.hasData` is `false` for a box wholly outside coverage. The approximate LV95↔WGS84 helpers are internal (about 3 m error at the periphery, not 1 m). The SWISSIMAGE attribution text is documented as layer-level, with the product page authoritative. The provider-neutral contracts are country-neutral; only Switzerland is implemented.
