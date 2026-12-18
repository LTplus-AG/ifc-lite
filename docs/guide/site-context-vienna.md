# Vienna municipal site context

The Stadt Wien adapters query municipal LoD2.1 generalized roofs and the 1 m digital terrain model (DGM) for a project extent. Each layer has its own `ContextDatasetDescriptor` with CC BY 4.0 attribution, WGS84 catalogue coverage hint and native frame. The municipal sheet index determines the candidate downloads for every request.

## Browser integration

`VIENNA_BUILDINGS_DATASET` uses provider `stadt-wien`, dataset `wien-generalisierte-dachmodelle` and adapter `stadt-wien-lod21-v1`. `VIENNA_TERRAIN_DATASET` uses the same provider, dataset `wien-dgm-1m` and adapter `stadt-wien-dgm-v1`.

Run `fetchViennaBuildings({ bounds, signal, fetch, parseCityGml })` and `fetchViennaTerrain({ bounds, signal, fetch, buildHeightGrid })` in the context worker. Supply the shared `IfcAPI.parseCityGmlBytes(bytes, '2')` and `IfcAPI.buildHeightGridBytes(bytes)` as callbacks that parse their serialized results. The methods return `{ snapshot, coverage, transport, fallback }`. Abort in-flight I/O using the signal and terminate the worker when replacing a synchronous WASM decode. A partial snapshot can be displayed where it has geometry. The fallback field indicates that the baseline is still needed, and null snapshots leave the baseline in place. Terrain has no municipal replacement claim where samples are missing, contradictory or rejected. The LoD2.1 building owner can lie outside the 100 m sheet search margin, so the adapter reports partial building coverage.

The municipal WFS catalogue accepts browser CORS requests. The asset ZIP host omits `Access-Control-Allow-Origin`. In the viewer worker, pass `fetch: createViennaSameOriginFetch(viewerOrigin)` to both adapters. The wrapper sends only ZIP downloads to the same-origin Edge route `/api/context/vienna`. An empty GET returns its `vienna-download-transport` capability and revision. Asset requests accept a layer and a municipal sheet identifier, for example `?layer=buildings&sheet=105-082` or `?layer=terrain&sheet=35%2F4`. The route constructs the upstream URL from a fixed municipal directory, refuses cross-origin browser requests and redirects, streams the body with declared and actual byte checks, and cancels upstream on disconnect or deadline. Its per-response ceilings are 8 MiB for buildings and 24 MiB for terrain. Each isolate allows up to four concurrent streams, 120 requests and 192 MiB of admitted responses per minute.

The browser can reuse a validated archive for 120 seconds in its private HTTP cache. After expiry it revalidates using the municipal ETag. Archives without a valid ETag and error responses use `no-store`. The direct Node path asks HTTP caches to revalidate. `release: null` denotes a mutable distribution. Preserve Stadt Wien attribution and indicate geometry or sampling modifications when reusing data.

For visual use, the viewer can pass `(bytes, lod) => JSON.parse(api.parseCityGmlDisplayBytes(bytes, "vienna-lod21", lod))` when that shared WASM capability is present. The adapter preserves polygon IDs, boundary paths, the display tessellation tolerances and the `display-only` source metadata. Derived building snapshots from this decoder deny analysis use. The strict callback still accepts `IfcAPI.parseCityGmlBytes`.

### Municipal streetscape points

`VIENNA_TREES_DATASET` describes the Stadt Wien Baumkataster layer `wien-baumkataster`, adapter `stadt-wien-baumkataster-v1`. `readViennaTrees({ bounds, signal, fetch })` returns inventory features and explicit gaps. Pass WGS84 bounds no larger than 0.014° east-west and 0.009° north-south. The query has a 1,500-record cap, a 2 MiB response budget, and a ten-second timeout. Each feature retains its municipal tree ID, longitude and latitude, and species if provided. The points carry no elevation or permitted shadow role. A viewer needs a separately established ground height to place a derived symbol.

- [Baumkataster Wien dataset](https://www.data.gv.at/katalog/dataset/c91a4635-8b7d-43fe-9b27-d95dec8392a7)
- [Stadt Wien Geoportal](https://www.wien.gv.at/stadtplanung/geoportal)
- [Official Geoportal download configuration](https://geoportal.wien.gv.at/map/main/geodaten/resources/GeodatenDownload.json)
- [Stadt Wien map sheet index](https://www.data.gv.at/katalog/dataset/b2d17060-b2f4-4cd7-a2e5-64beccfeb4c1)
- [LoD2.1 dataset and licence](https://www.data.gv.at/datasets/86d88cae-ad97-4476-bae5-73488a12776d?locale=de)
- [DGM product](https://www.wien.gv.at/stadtplanung/digitales-gelaendemodell-produktinformation)
- [Municipal licensing and attribution](https://digitales.wien.gv.at/ogd-nutzungsbedingungen/)

## Placement

Pass `[west, south, east, north]` as easting/northing metres in EPSG:31256 (MGI / Austria GK East, M34). EPSG lists northing before easting. The WFS 1.0 response and CityGML ordinates use GIS x/y order, and the GeoTIFF tie points use the same east/north convention. Terrain grid coordinates are at pixel centres. The source and snapshot heights stay in EPSG:8881 (Wiener Null). `viennaHeightToAdria` adds exactly 156.68 m for Austrian Trieste-gauge heights, EPSG:5778. An ellipsoidal or other vertical datum requires its own qualified operation. The viewer owns the IFC transform and must establish the IFC height datum.

Independent municipal survey marks from WFS `ogdwien:HOEHENFESTPKTADRIAOGD` are checked in `packages/site-context/test/vienna.test.ts`. The marks are fixed survey rivets.

| Control | EPSG:31256 east, north (m) | WGS84 longitude, latitude | Wiener Null / Adria (m) |
| --- | --- | --- | --- |
| DPT, church at Am Kahlenberg 38 | 335.566, 348523.056 | 16.33664978, 48.27505861 | 299.512 / 456.192 |
| HJM, Schüttaustraße 12/9 near the Danube | 6394.258, 343502.787 | 16.41820003, 48.22988129 | 5.690 / 162.370 |

PROJ `cs2cs EPSG:31256 EPSG:4326 -f %.8f` with EPSG axis order returns latitude 48.27505856 and 48.22988124 respectively, with the published longitudes to eight decimals. The package test exercises the existing offline projection and the independently published height pairs. Strict cross-CRS operations can require the Austrian precision grid from the host.

- [MA 41 download frame and units](https://www.wien.gv.at/stadtplanung/geodatenviewer-ogd-daten-herunterladen)
- [Stadt Wien height-control WFS capabilities](https://data.wien.gv.at/daten/geo?service=WFS&request=GetCapabilities&version=2.0.0)

## Request limits and live checks

Each AOI is at most 1,000 m per side. Per layer there is one index request with a 1 MiB response budget, then up to 16 building sheets or four terrain sheets. Building sheets that intersect the AOI load before padded neighbours, ordered by distance to the project centre. The asset byte budgets are 36 MiB and 64 MiB respectively. Each asset downloads as a complete ZIP because the municipal TIFF is packaged inside the archive. Entry limits are 48 MiB CityGML or 26 MiB GeoTIFF, with aggregate inflated payload limits of 288 MiB and 104 MiB. Building selection is capped at 2,500 objects, four million mesh scalars and 1.5 million snapshot metadata work units.

MA 41 repeats the same polygons in LoD2 solids and semantic surfaces. The adapter replaces identical solid copies with local references to their semantic definitions. It filters source members by coordinate bounds, then hands whole members to the shared Rust decoder in batches of up to 16 members, with a 2 MiB grouping target and a 256-batch request ceiling. Individual members are kept whole. Terrain samples at 4 m across a maximum 252 × 252 grid, retaining missing samples and deduplicating the shared sheet edges. The request deadline is 45 seconds with a 15-second per-request timeout. Runtime memory also includes the decoder and allocator.

Baseline Node v24.22.3 measurements before centre-first admission from macOS 27.0.0 arm64 (Apple M5 Pro) on 2026-12-16. The shared WASM was built from the same Rust sources, using the Amsterdam worktree's artifact (source revision `56366162c9`, binary SHA-256 `a9b29b9cb86a0218931d653fdada318864bc5e7d092583fcc49062f8d3682dd4`). First and repeat runs shared the Node process, and Node used no local HTTP body cache. Each pair returned identical transfer bytes and mesh counts. Elapsed time includes transport, archive handling, decode and snapshot assembly.

| AOI | Layer | Transfer per run (bytes) | First / repeat elapsed (ms) | First / repeat WASM + JSON (ms) | Features / triangles |
| --- | --- | ---: | ---: | ---: | ---: |
| Kahlenberg 100 × 100 m | Buildings | 236,342 | 1,189 / 417 | 124 / 45 | 22 / 785 |
| Kahlenberg 100 × 100 m | DGM | 13,962,989 | 4,582 / 4,296 | 4 / 2 | 1 / 1,352 |
| Reichsbrücke 510 × 510 m | Buildings | 5,221,011 | 5,290 / 5,732 | 1,397 / 1,667 | 156 / 20,174 |
| Reichsbrücke 510 × 510 m | DGM | 10,676,261 | 3,421 / 3,754 | 38 / 50 | 1 / 32,768 |
| Innere Stadt 1,000 × 1,000 m | Buildings | 22,480,623 | 10,330 / 11,806 | 917 / 1,263 | 302 / 16,270 |
| Innere Stadt 1,000 × 1,000 m | DGM | 13,953,895 | 4,489 / 4,451 | 117 / 110 | 1 / 125,000 |

In-flight cancellation requested after 150 ms rejected after 153 ms with two requests started. Peak cumulative process RSS was 727,232 KiB, including all previous cases in the same process. Dense city sheets contained 272,228,834 uncompressed bytes and the adapter inflated 91,914,631 bytes within its 96 MiB limit. Building coverage was partial at all sites. The shared decoder refused some non-planar polygons, and the medium and dense results reached the metadata budget. DGM coverage was complete at all three sites. DGM sample heights ranged from 293.356 to 306.944 m at Kahlenberg and 0.650 to 14.702 m at Reichsbrücke in Wiener Null. The DGM is bare-earth terrain and provides neither bridge meshes nor surveyed bathymetry.

All three combined real-data GLBs round-tripped through the canonical v2 encoder and decoder. Placement against an authoring-tool IFC requires viewer validation. After building the package and WASM, run `node packages/site-context/scripts/live-smoke-vienna.mjs` for these measurements. Set `VIENNA_SMOKE_OUTPUT_DIR` to save the canonical GLBs and `VIENNA_SMOKE_WASM_DIR` to use a compatible local WASM build.

### Centre-first and relay validation

The same strict WASM and machine verified the larger centre-first budget. Kahlenberg retained 22 buildings in 991/385 ms. Reichsbrücke returned 294 buildings from six sheets in 3,532/3,524 ms, up from 156 buildings and three sheets. Innere Stadt loaded all 12 candidate sheets, including the previously excluded central sheets 105-082 (43,376,664 inflated bytes) and 106-082 (34,604,556 bytes). It returned 575 buildings and 25,437 building triangles in 14,763/15,423 ms with 22,480,623 bytes per run. The wider workload took longer and raised cumulative RSS to 807,344 KiB despite eliminating redundant archive copies and duplicate semantic labels. Strict nonplanar face refusals and the snapshot metadata cap still leave partial building coverage. The DGM was complete at all three controls. In-flight cancellation rejected at 156 ms after two requests started.

Two additional project bounds, `[-2250,339250,-1950,339550]` in the west and `[10050,343280,10360,343570]` in the east, produced 313 and 236 buildings through the local same-origin relay and complete DGM. The tree WFS yielded 129 admitted points near Schwedenplatz and 348 in a western inventory window after exact WGS84 clipping.

Chromium 152, in a local cross-origin isolated page and module worker, fetched the full 3,601,595-byte building ZIP in 1,232 ms and the full 13,953,187-byte DGM ZIP in 4,008 ms. Repeat reads used zero network bytes and took 6 and 16 ms. The relay rejected a malformed sheet with 400 and a browser abort interrupted an uncached read. A direct CORS WFS call returned the Schwedenplatz trees. These browser measurements qualified the local route implementation. The hosted endpoint and canonical IFC viewer placement are separate checks.

A dense-only run of the final implementation through the local relay reproduced 575 buildings, 25,437 building triangles and complete DGM. Building requests took 15,542/14,652 ms in Node, which has no configured HTTP body cache. Process peak RSS reached 872,384 KiB. The browser cache result above applies to the ZIP transfer, while the client still has to inflate and decode the archived geometry.

The live smoke script supports `VIENNA_SMOKE_RELAY_ORIGIN` for a local or hosted same-origin route, `VIENNA_SMOKE_SITE` to select one named case, and `VIENNA_SMOKE_DISPLAY=1` to require the shared display decoder.
