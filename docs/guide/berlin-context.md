# Berlin city context

The Berlin provider supplies official LoD2 buildings and DGM1 terrain for bounded project areas. It uses live source coverage across Berlin. A project supplies a rectangle in EPSG:25833, with sides up to 1 km, and an explicit compatible IFC vertical reference for placement. The provider retains native east, north and DHHN2016 normal-height coordinates. The data supports contextual placement. A survey or independent model control is still needed for project certification.

## Sources and rights

| Layer | Official sources | Delivery |
| --- | --- | --- |
| Buildings | [Berlin LoD2 dataset](https://gdi.berlin.de/geonetwork/srv/api/records/8a7ea996-7955-4fbb-8980-7be09be6f193), [ATOM tile inventory](https://gdi.berlin.de/data/a_lod2/atom/0.atom) | 1 km CityGML 1.0 ZIPs. The inspected envelope declares `urn:adv:crs:ETRS89_UTM33*DE_DHHN2016_NH`. |
| Terrain | [Berlin DGM1 dataset](https://gdi.berlin.de/geonetwork/srv/api/records/f0e8ff09-2887-3446-9c53-81dbc45af03c), [INSPIRE elevation dataset](https://gdi.berlin.de/geonetwork/srv/api/records/b164e437-8801-4f61-a257-d8c84e1335cd), [Berlin survey specifications](https://www.berlin.de/sen/stadt/stadtdaten/geoinformation/landesvermessung/geotopographie-atkis/dgm-digitale-gelaendemodelle/) | WCS 2.0.1 on the public `/services/wms/el_dgm` route. A live [ATOM tile inventory](https://gdi.berlin.de/data/dgm1/atom/0.atom) supplies 2 km XYZ ZIPs when WCS fails. |

The datasets publish [Datenlizenz Deutschland – Zero – Version 2.0](https://www.govdata.de/dl-de/zero-2-0). The descriptors allow display, analysis, export, offline use and caching, and snapshots preserve the source credit and licence link. Releases are explicitly mutable. ATOM inventory and ZIP requests use the browser's HTTP cache with mandatory revalidation. WCS requests use `no-store`. The adapter neither persists its own archive cache nor treats a URL as an immutable source revision. A saved snapshot fixes its own payload; its provenance identifies the source route and contributing tiles. WCS and ATOM acquisitions may differ. Fallback uses ATOM for the whole grid to avoid mixing vintages inside a mesh.

Verified on 2026-12-16 with an `Origin: https://ifclite.dev` request. The public ATOM feed, ZIPs and WCS responses provided wildcard CORS with no credentials. The WCS capabilities document advertises an internal URL, so the adapter uses the verified public URL. A ZIP probe returned 206, but a single deflate stream cannot be spatially windowed. The loader issues zero Range requests and reads only admitted tile archives. The browser must support fetch, abortable streams and worker-side [raw deflate decompression](https://github.com/mdn/browser-compat-data/blob/main/api/DecompressionStream.json). The smoke used Node worker threads and exercised the public CORS headers.

## Coverage and limits

LoD2 looks up tiles in the live inventory, considers tiles within a 150 m margin and retains whole building members whose bounds intersect the request. Tile coordinates and stable Berlin source IDs determine deduplication. The margin admits ordinary cross-tile building overhangs. Buildings assigned to a more distant tile can be omitted. Interior rings and in-member surface references are retained. Terrain-intersection curves are omitted because the building mesh does not use them. Invalid, missing and budget-exhausted tiles or decoder pages produce partial coverage.

The LoD2 budget is one inventory request, up to nine tile requests, 72 MiB cumulative transfer input, 128 MiB expanded per tile, 32 MiB cropped output, 3,000 building members, and 8 Mi scalar elements across decoded pages. Pages target 2 MiB. ATOM inventories cap at 256 KiB. Tile ZIPs must contain one admitted deflate member with valid size and CRC. Building clipping retains the whole object rather than cutting its mesh at the AOI.

The DGM normal path requests a single WCS grid at the native 1 m source lattice, capped at 12 MiB. It checks the response CRS, affine, dimensions and row order before admitting heights. Larger windows sample that lattice at an integer spacing and keep their edge samples, with at most 201 sample positions per side. The source mask is carried on admitted samples. The ATOM fallback uses at most four eligible XYZ tiles, 80 MiB of transfer input and 144 MiB expanded per tile. Missing samples are masked, and Rust omits triangles that touch the mask. The shared request deadline is 30 seconds with an 8-second WCS attempt, leaving time for fallback. The worker host terminates obsolete work during synchronous WASM decoding.

## Placement controls

- Berlin's independent [SAPOS navigation controls](https://www.berlin.de/sen/stadt/_assets/stadtdaten/geoportal/landesvermessung/raumbezug/flyer_kontrollpunkte.pdf#page=2) publish geographic and UTM coordinates. PROJ 9.9 projected the rounded Preußenpark control to E385444.673 N5817176.043, about 0.05 m from the published E385444.7 N5817176.0. The automated test checks the library projection with a 0.15 m tolerance. Live DGM at the nearby pixel centre E385444.5 N5817176.5 returned 37.05 m, 0.05 m below the published ground-mounted marker height of 37.1 m NHN.
- At Rathausbrücke, PROJ projected the visual-check longitude/latitude 13.4061°, 52.5168° to E391846.030 N5819714.602. The nearby DGM sample at E391846.5 N5819714.5 returned 35.30 m NHN. This is a terrain sample for contextual IFC placement. The separate [Mühlendamm downstream gauge](https://pegelonline-prod.wsv.de/gast/stammdaten?pegelnr=582730) documents a 28.00 m DHHN2016 gauge zero. A gauge zero is a water-stage reference. Bridge decks and water-bottom elevations are outside the DGM contract.
- Spreebogen's published marker is 40.5 m NHN. Its nearest WCS cell is 36.75 m in the stepped embankment. The 3.75 m difference shows why the exact marker surface matters. Adlershof's stone control is 36.2 m NHN and its nearby WCS cell is 34.76 m. These are contextual comparisons with different physical surfaces.

Run `node packages/site-context/scripts/live-smoke-berlin.mjs` after building the site-context package. Set `BERLIN_WASM_JS` and `BERLIN_WASM_BINARY` to the paired WASM glue and binary that expose `IfcAPI.parseCityGmlBytes` and `IfcAPI.buildHeightGridBytes` for the full decode. Set `BERLIN_SMOKE_GLB` to write a v2 snapshot of the Rathausbrücke area after local re-admission. The harness logs transfer body bytes, preparation and total elapsed time, payload digest, sample counts, courtyard rings, geometry totals and process RSS. Its warm ATOM path sends real conditional HTTP requests. WCS warm runs issue fresh requests.

## Live measurements

One cold and one warm run per layer on 2026-12-16 using Node 24.22.3, a single
worker thread, Apple M5 Pro arm64, macOS Darwin 27.0.0 and 48 GiB RAM. Other
build jobs were active on the host. The real shared city-model WASM came from
the viewer worktree at `689fbef1e8b98979ee2c3493f6b7afb5dfb869cc`, whose
Rust city-model, geometry and bindings sources matched the Berlin branch.
Transfer measures response-body bytes, excluding HTTP headers. Elapsed times
include transfer, preparation and WASM snapshot admission. The small cold
terrain time also includes encoding and re-admitting the two-layer GLB.

| Request | Layer | Cold / warm MiB | Cold / warm seconds | Output |
| --- | --- | ---: | ---: | --- |
| Rathausbrücke and Nikolaiviertel, 160 × 130 m | LoD2 | 7.97 / 0 | 6.45 / 4.87 | 23 parent IDs, 50 building/part records, 2,375 triangles |
| Rathausbrücke and Nikolaiviertel | DGM | 0.12 / 0.12 | 0.32 / 0.24 | 20,800 valid samples, 41,022 triangles |
| Mühlendamm, 360 × 360 m | LoD2 | 7.97 / 0 | 3.51 / 3.33 | 74 parent IDs, 245 building/part records, 7,772 triangles |
| Mühlendamm | DGM | 0.74 / 0.74 | 0.35 / 0.42 | 32,761 valid samples, 64,800 triangles |
| Dense Mitte, 1,000 × 1,000 m | LoD2 | 22.46 / 0 | 13.78 / 7.50 | 1,711 building/part records, 69,041 triangles, 46 input interior rings |
| Dense Mitte | DGM | 5.66 / 5.66 | 1.64 / 1.68 | 28,224 valid samples, 55,778 triangles |

All cold/warm pairs returned identical payload digests. The harness peaked at
545 MiB process RSS across the sequence, including the HTTP revalidation
harness cache and WASM. RSS is an observation on this host. The request budgets
bound input and output independently. Aborting during the first tile request
returned in 209 ms total, including the inventory download and a deliberately
delayed abort, with only 130,842 response bytes received. Forced WCS failure
loaded the small DGM from one official XYZ archive in 6.90 s with 16.39 MiB of
transfer and all 20,800 samples. A separate run also exercised automatic
fallback after an upstream WCS fetch failure on the dense extent.

All LoD2 runs retained usable geometry and reported partial coverage. The
shared parser rejected some source polygons at its relative planarity
tolerance of `1e-6`, and some building parents had no renderable surfaces.
Source geometry is left unaltered. Per-surface diagnostic ledgers remain
transient in the worker; snapshots retain display ranges, source attributes,
observed surface counts and bounded diagnostics.

For a direct courtyard check, Berlin tile `391_5820` contains part
`DEBE3DYXjiGqaEhz` with a 1,380 m² ground-surface interior ring. The projected
vertical probe through E391690.201 N5820085.692 hit zero of its 159 decoded
triangles. A probe through E391689 N5820114 hit a triangle in that same part.
Other parts in the parent building may occupy the courtyard. At the
Rathausbrücke crossing, the public DGM subset contains 30.75 m NHN channel
samples and approximately 32.6–33.5 m NHN adjacent surfaces. At the
Mühlendamm downstream gauge area the separate subset returned
31.21–32.26 m NHN. The mesh depicts the DGM surface through both windows.

## Display-only roof fidelity

The strict path continues to call `parseCityGmlBytes`. To produce an explicitly
display-only derivative, pass the callback
`bytes => JSON.parse(api.parseCityGmlDisplayBytes(bytes, 'berlin-lod2', '2'))`
to `berlinLod2Snapshot` with `{ geometryUse: 'display-only', signal }`. The
adapter checks that the decoder attests the requested mode, retains its
coverage diagnostics, and denies analysis on the derivative. The original
CityGML and its licence remain available to the strict path. Recovered faces
carry their source polygon ID where present, XML node, index range and
quantization fit values. The viewer retains strict model admission while it
has a shared mesh store for display and analysis.

Measurements below used identical downloaded pages in the existing strict and
opt-in shared display paths. The two snapshots retained the same drawable
object counts and native height frame. Some faces still exceeded the recovery
criterion, and both paths report the omissions. The table counts per decoder
diagnostic, so overlapping requests can include the same source polygons.

| Area | Strict → display face refusals | Recovered roof faces | Strict → display roof triangles |
| --- | ---: | ---: | ---: |
| Rathausbrücke / Nikolaiviertel | 82 → 2 | 50 | 437 → 619 |
| Mühlendamm | 490 → 9 | 279 | 675 → 1,897 |
| Dense Mitte, 1 km square | 3,344 → 85 | 2,026 | 7,738 → 17,356 |
| Preußenpark | 104 → 2 | 50 | 777 → 974 |
| Adlershof | 107 → 0 | 91 | 130 → 433 |
| Dense Mitte courtyard control | 198 → 2 | 99 | 670 → 1,332 |

The real part `DEBE3DYXjiGqaEhz` still has zero intersections at the vertical
courtyard probe E391690.201 N5820085.692 in both modes. The nearby in-building
probe E391689 N5820114 intersects once in strict mode and twice in display
mode. The dense display snapshot admitted 82,419 triangles, compared with
69,041 strict. The two-layer Rathausbrücke display derivative was written and
re-admitted as v2 with its analysis denial intact. The live smoke can exercise
the display WASM and compare cold/warm output with
`BERLIN_SMOKE_GEOMETRY=display-only`.

## Municipal streetscape inputs

`readBerlinStreetscape` uses the [Detailnetz WFS](https://www.geoportal.de/info/cf374cd3-d0b8-3e6a-92c3-75e18dd595a1)
for road centre lines and bridge traces, [ALKIS WFS](https://www.distributions.informationgrid.eu/trefferanzeige?docuuid=66e083ae-2564-3b82-9f77-0c770703f109&inspire=inspire_true&type=service)
for water polygons, and [Baumbestand Berlin](https://daten.berlin.de/datensaetze?tags=GRIS)
for official street tree points. The sources use [Datenlizenz Deutschland – Zero – Version 2.0](https://www.govdata.de/dl-de/zero-2-0).
The result keeps source feature IDs and a stable segment ordinal for split
bridge traces. Coordinates are CRS84 longitude/latitude. Bridge geometry is
a horizontal line trace. It supplies no deck surface or elevation.

The worker transport accepts a WGS84 rectangle up to 500 m per side, four
selectable layer kinds, a 4 MiB response budget, at most 1,000 WFS features
per layer, 80,000 positions and a 15-second request deadline. It requests only
the selected kinds and preserves the coverage of successful layers when
another layer fails. An authoritative zero-result response can omit the CRS.
No persistent cache is created for these mutable WFS responses.

Chromium 152 fetched both LoD2 feed and ZIP, the DGM WCS subset and all four
municipal WFS calls cross-origin with credentials omitted. The ZIP, feed and
terrain responses returned HTTP 200 with CORS response type, and Chromium
supported raw deflate. The Rathausbrücke–Mühlendamm streetscape capture returned
35 road lines, four water polygons, three named bridge traces and 152 street
tree points. Two browser request batches returned identical feature counts
in 201 ms and 53 ms. Tests also exercise source failure, cancellation, the area
limit and verified empty water coverage.

### Display worker and WFS measurements

The live display worker used Node 24.22.3 on Apple M5 Pro with the shared extras
WASM binary SHA-256
`c8ca97eca904382d054f626f752d176311a01cd13fe6c94d59af5fb15ce1731d`.
The stricter mode of the same binary returned the original counts on all six
captured requests. On identical dense Mitte bytes, worker decoder time was
0.95 s strict and 0.98 s display. A separate live cold/warm run produced the
same digests across all six building and terrain pairs.

| Live display LoD2 request | Cold / warm transferred | Cold / warm total |
| --- | ---: | ---: |
| Rathausbrücke | 7.97 / 0 MiB | 3.48 / 0.82 s |
| Mühlendamm | 7.97 / 0 MiB | 2.92 / 0.82 s |
| Dense Mitte | 22.46 / 0 MiB | 9.09 / 2.78 s |

These are single observations on this host, including network variation.
Peak process RSS was 603 MiB across the live sequence, including the benchmark
HTTP cache. Cancelling during the first tile transfer returned in 122 ms
total with 261,374 response bytes read. The DGM archive fallback served
20,800 valid samples in 5.85 s after an induced WCS 503. The actual display
WASM courtyard probe hit no triangles at the opening, and the nearby probe
hit two, with the analysis denial still present.

The no-store municipal worker returned identical feature digests on its
cold/warm pairs. Rathausbrücke used 142,061 bytes in 299/223 ms. Preußenpark
used 243,692 bytes in 190/192 ms and returned 35 road lines and 306 trees,
with authoritative empty water and bridge layers. Adlershof used 67,059 bytes
in 230/175 ms and returned 11 road lines, three water polygons, 77 trees and
an authoritative empty bridge layer.
