# Berlin city context qualification

Maintainer qualification notes, live smoke harness instructions, internal
budgets and placement checks for the Berlin site-context provider. For the
user-facing summary of sources, rights and area limits, see
[Berlin city context](../guide/berlin-context.md).

## Source transport and CORS checks

Verified on 2026-12-16 with an `Origin: https://ifclite.dev` request. The public
ATOM feed, ZIPs and WCS responses provided wildcard CORS with no credentials.
The WCS capabilities document advertises an internal URL, so the adapter uses
the verified public URL. A ZIP probe returned 206, but a single deflate stream
cannot be spatially windowed. The loader issues zero Range requests and reads
only admitted tile archives. The browser must support fetch, abortable streams
and worker-side
[raw deflate decompression](https://github.com/mdn/browser-compat-data/blob/main/api/DecompressionStream.json).
The smoke used Node worker threads and exercised the public CORS headers. The
browser revalidates cached ATOM inventories and ZIPs on every request
(`no-cache`). WCS requests use `no-store`.

## Internal budgets and limits

LoD2 looks up tiles in the live inventory, considers tiles within a 150 m margin
and retains whole building members whose bounds intersect the request. Tile
coordinates and stable Berlin source IDs determine deduplication. The margin
admits ordinary cross-tile building overhangs. Buildings assigned to a more
distant tile can be omitted. Interior rings and in-member surface references are
retained. Terrain-intersection curves are omitted because the building mesh does
not use them. Invalid, missing and budget-exhausted tiles or decoder pages
produce partial coverage.

The LoD2 budget is one inventory request, up to nine tile requests, 72 MiB
cumulative transfer input, 128 MiB expanded per tile, 32 MiB cropped output,
3,000 building members, and 8 Mi scalar elements across decoded pages. Pages
target 2 MiB. ATOM inventories cap at 256 KiB. Tile ZIPs must contain one
admitted deflate member with valid size and CRC. Building clipping retains the
whole object rather than cutting its mesh at the AOI.

The DGM normal path requests a single WCS grid at the native 1 m source lattice,
capped at 12 MiB. It checks the response CRS, affine, dimensions and row order
before admitting heights. Larger windows sample that lattice at an integer
spacing and keep their edge samples, with at most 201 sample positions per side.
The source mask is carried on admitted samples. The ATOM fallback uses at most
four eligible XYZ tiles, 80 MiB of transfer input and 144 MiB expanded per tile.
Missing samples are masked, and Rust omits triangles that touch the mask. The
shared request deadline is 30 seconds with an 8-second WCS attempt, leaving time
for fallback. The worker host terminates obsolete work during synchronous WASM
decoding.

`readBerlinStreetscape` accepts a WGS84 rectangle up to 500 m per side, four
selectable layer kinds, a 4 MiB response budget, at most 1,000 WFS features per
layer, 80,000 positions and a 15-second request deadline. It requests only the
selected kinds and preserves the coverage of successful layers when another
layer fails. An authoritative zero-result response can omit the CRS. No
persistent cache is created for these mutable WFS responses.

## Placement controls

- Berlin's independent [SAPOS navigation controls](https://www.berlin.de/sen/stadt/_assets/stadtdaten/geoportal/landesvermessung/raumbezug/flyer_kontrollpunkte.pdf#page=2) publish geographic and UTM coordinates. PROJ 9.9 projected the rounded Preußenpark control to E385444.673 N5817176.043, about 0.05 m from the published E385444.7 N5817176.0. The automated test checks the library projection with a 0.15 m tolerance. Live DGM at the nearby pixel centre E385444.5 N5817176.5 returned 37.05 m, 0.05 m below the published ground-mounted marker height of 37.1 m NHN.
- At Rathausbrücke, PROJ projected the visual-check longitude/latitude 13.4061°, 52.5168° to E391846.030 N5819714.602. The nearby DGM sample at E391846.5 N5819714.5 returned 35.30 m NHN. This is a terrain sample for contextual IFC placement. The separate [Mühlendamm downstream gauge](https://pegelonline-prod.wsv.de/gast/stammdaten?pegelnr=582730) documents a 28.00 m DHHN2016 gauge zero. A gauge zero is a water-stage reference. Bridge decks and water-bottom elevations are outside the DGM contract.
- Spreebogen's published marker is 40.5 m NHN. Its nearest WCS cell is 36.75 m in the stepped embankment. The 3.75 m difference shows why the exact marker surface matters. Adlershof's stone control is 36.2 m NHN and its nearby WCS cell is 34.76 m. These are contextual comparisons with different physical surfaces.

## Smoke harness

Run `node packages/site-context/scripts/live-smoke-berlin.mjs` after building
the `site-context` package. Set `BERLIN_WASM_JS` and `BERLIN_WASM_BINARY` to
the paired WASM glue and binary that expose `IfcAPI.parseCityGmlBytes` and
`IfcAPI.buildHeightGridBytes` for the full decode. Set `BERLIN_SMOKE_GLB` to
write a v2 snapshot of the Rathausbrücke area after local re-admission. The
harness logs what it transferred and decoded. Its warm ATOM path sends real
conditional HTTP requests. WCS warm runs issue fresh requests.

## Live qualification (historical, 2026-12-16)

Live runs on 2026-12-16, decoded with the shared city-model WASM. Repeated runs
returned identical payload digests.

| Request | Layer | Output |
| --- | --- | --- |
| Rathausbrücke and Nikolaiviertel, 160 × 130 m | LoD2 | 23 parent IDs, 50 building/part records, 2,375 triangles |
| Rathausbrücke and Nikolaiviertel | DGM | 20,800 valid samples, 41,022 triangles |
| Mühlendamm, 360 × 360 m | LoD2 | 74 parent IDs, 245 building/part records, 7,772 triangles |
| Mühlendamm | DGM | 32,761 valid samples, 64,800 triangles |
| Dense Mitte, 1,000 × 1,000 m | LoD2 | 1,711 building/part records, 69,041 triangles, 46 input interior rings |
| Dense Mitte | DGM | 28,224 valid samples, 55,778 triangles |

Forced WCS failure loaded the small DGM from one official XYZ archive with all
20,800 samples.

All LoD2 runs retained usable geometry and reported partial coverage. In these
runs the shared parser still rejected source polygons at its relative planarity
tolerance of `1e-6`, and some building parents had no renderable surfaces.

Berlin publishes its coordinates in millimetres, and that rounding alone bends
many roofs by more than this tolerance. The parser now keeps a surface if the
rounding explains the bend, and still reports the others. The triangle counts
above are from before this change. Source geometry is left unaltered.
Per-surface diagnostic ledgers remain transient in the worker; snapshots retain
display ranges, source attributes, observed surface counts and bounded
diagnostics.

For a direct courtyard check, Berlin tile `391_5820` contains part
`DEBE3DYXjiGqaEhz` with a 1,380 m² ground-surface interior ring. The projected
vertical probe through E391690.201 N5820085.692 hit zero of its 159 decoded
triangles. A probe through E391689 N5820114 hit a triangle in that same part.
Other parts in the parent building may occupy the courtyard. At the
Rathausbrücke crossing, the public DGM subset contains 30.75 m NHN channel
samples and approximately 32.6–33.5 m NHN adjacent surfaces. At the
Mühlendamm downstream gauge area the separate subset returned
31.21–32.26 m NHN. The mesh depicts the DGM surface through both windows.

## Municipal streetscape live checks

Chromium 152 fetched all four municipal WFS calls cross-origin with credentials
omitted. The Rathausbrücke–Mühlendamm capture returned
35 road lines, four water polygons, three named bridge traces and 152 street
tree points. Preußenpark returned 35 road lines and 306 trees, with authoritative
empty water and bridge layers. Adlershof returned 11 road lines, three water
polygons, 77 trees and an authoritative empty bridge layer. Repeated runs
returned identical features.
