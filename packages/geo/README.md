# @ifc-lite/geo

Headless CRS engine for IFC-Lite. Resolve a coordinate reference system from
an EPSG code, a name or a WKT, convert points to and from WGS84, read the grid
convergence and point scale factor at a point, and look up the EGM96 geoid
undulation.

It runs in Node and in the browser, and it makes no network request unless
you install a loader. This is the engine the IFC-Lite viewer places models on
a map with; it was extracted so the CLI, the MCP server and the SDK can use
the same code.

## Installation

```bash
npm install @ifc-lite/geo
```

The package is ESM-only (`import`, no `require`) and needs Node 18 or later.

## Usage

```ts
import { resolveCrs } from '@ifc-lite/geo';

// Any one of epsg, name or wkt identifies the CRS.
const lv95 = await resolveCrs({ epsg: 2056 });      // or { name: 'LV95' }
if (!lv95) throw new Error('unknown CRS');

// CRS -> WGS84. East comes first: [easting, northing] in, [longitude, latitude] out.
lv95.toWgs84([2600000, 1200000]);                   // [7.4386..., 46.9510...]

// WGS84 -> CRS.
lv95.fromWgs84([7.438632, 46.951083]);              // [2599999.97..., 1200000.03...]

// A third component is carried through unchanged (see "Heights").
lv95.toWgs84([2600000, 1200000, 540]);              // [7.4386..., 46.9510..., 540]

// Grid convergence (radians) and point scale factor at a point.
const factors = lv95.gridFactors(2600000, 1200000); // { gamma, pointScale }
```

## Units: projected coordinates are always metres

**A transformer takes and returns projected coordinates in metres, even when
the CRS is defined in feet.** It does not read or write the CRS's own numbers
for a foot-based CRS such as a US State Plane zone. `linearUnit` tells you
what the CRS's own unit is, so you can convert:

```ts
import { resolveCrs } from '@ifc-lite/geo';

// NAD83 / California zone 3 (ftUS). Its false origin, 36.5 N 120.5 W, is at
// E 6,561,666.667 ftUS, N 1,640,416.667 ftUS in the CRS's own numbers.
const zone3 = await resolveCrs({ epsg: 2227 });
if (!zone3?.linearUnit) throw new Error('unknown CRS');
zone3.linearUnit;                                  // { name: 'US survey foot', toMetres: 0.3048006096... }

const { toMetres } = zone3.linearUnit;
zone3.toWgs84([6561666.667 * toMetres, 1640416.667 * toMetres]); // [-120.5, 36.5]

const metres = zone3.fromWgs84([-120.5, 36.5]);    // [2000000.0001..., 500000.0001...]
const feet = metres && [metres[0] / toMetres, metres[1] / toMetres]; // [6561666.667, 1640416.667]
```

Passing the feet values straight to `toWgs84` reads them as metres, 3.28
times too large, and lands thousands of kilometres away. `linearUnit` is
`null` for a geographic CRS (whose coordinates are degrees) and for a unit the
package does not recognise.

## API

### `resolveCrs(input)`

<!-- docs-check: skip -->
```ts
resolveCrs(input: { epsg?: number | string; name?: string; wkt?: string }): Promise<CrsTransformer | null>
```

Resolves to `null` when the CRS cannot be identified.

| Field | Accepts |
|---|---|
| `epsg` | `2056`, `'2056'` or `'EPSG:2056'` |
| `name` | `'EPSG:2056'`, or an alias authoring tools write: `LV95`, `LV03`, `RD New`, `British National Grid`, `Lambert-93`, `ETRS89 / UTM zone 32N`, and others |
| `wkt` | WKT1 or WKT2, single or compound (the horizontal part is used) |

When more than one field is given, a readable `wkt` defines the CRS, then
`epsg`, then `name`. A WKT that carries an EPSG identifier resolves through the
registry rather than through its own parameters, and keeps a `TOWGS84` and an
extent (`USAGE`/`BBOX`) it states.

A readable WKT without an EPSG identifier supplies its own definition. A
geographic datum alias (such as `EPSG:4326` or `EPSG:4258`) with a UTM zone uses
that datum's UTM projection. Other lookups (a code from `epsg`, an `EPSG:<code>`
name, a name alias or a WKT identifier) reuse a suitable cached definition, then
try the datum-shift grid table, when a grid loader is installed and the code has
a grid (see "Accuracy"); the EPSG index bundled in `@ifc-lite/data` (7000+ codes,
loaded on first use); a UTM zone named in the input (`... / UTM zone 32N`); and
last the EPSG definition loader if you installed one.

### `CrsTransformer`

| Member | Meaning |
|---|---|
| `toWgs84([x, y, z?])` | CRS coordinates to WGS84 `[longitude, latitude, z?]`. |
| `fromWgs84([lon, lat, z?])` | WGS84 to CRS coordinates `[x, y, z?]`. |
| `gridFactors(x, y)` | `{ gamma, pointScale }` at a point, or `null`. |
| `kind` | `'projected'` or `'geographic'`. |
| `linearUnit` | The CRS's own unit, `{ name, toMetres }`, or `null` (see "Units"). |
| `epsg` | The EPSG code the input resolved through, or `null`. |
| `datumShift` | How the datum shift to WGS84 is done (see "Accuracy"). |
| `definition` | The proj4 definition in use. Treat it as opaque. |

**Units and axis order.** A projected CRS is read and written in **metres**,
whatever unit the CRS is defined in (see "Units" above). A geographic CRS and
WGS84 use degrees. East or longitude is always first.

**Refusals.** `toWgs84` and `fromWgs84` return `null` instead of a wrong
position, alike in both directions: for a non-finite input, a latitude or
longitude out of range, a point outside the coverage of a loaded datum grid,
and a WGS84 position outside the extent the WKT declares.

**Grid factors.** `gamma` is the grid convergence in radians,
counter-clockwise positive: grid north is true north rotated by `+gamma`.
`pointScale` is grid distance over distance on the WGS84 ellipsoid. Both are
measured by central differences through the projection, so they work for any
projection, and they include the datum shift. They agree with PROJ to 5e-11 on
transverse Mercator, Lambert conformal conic and Krovak (the test oracle,
`src/__fixtures__/proj-oracle.json`). `gridFactors` is `null` for a geographic
CRS and within 0.1 degrees of a pole. To reduce a ground distance to the grid
you also need the height: multiply `pointScale` by `R / (R + h)`.

### Network loaders and engines

Two things can need the network, and both are off until you turn them on:

```ts
import { configureCrsLoaders, epsgIoDefinitionLoader, projCdnGridLoader } from '@ifc-lite/geo';

configureCrsLoaders({
  epsgDefinition: epsgIoDefinitionLoader(), // epsg.io, for codes the bundled index lacks
  gridFile: projCdnGridLoader(),            // cdn.proj.org, datum-shift grids
});
```

Both factories use the global `fetch` and accept your own:
`epsgIoDefinitionLoader(fetch)` and `projCdnGridLoader({ fetch, baseUrl,
timeoutMs })`, where `baseUrl` defaults to `https://cdn.proj.org` and
`timeoutMs` to 15 000 ms. A loader is just a
function, so you can read grids from disk or a mirror instead:

```ts
import { readFile } from 'node:fs/promises';
import { configureCrsLoaders } from '@ifc-lite/geo';

configureCrsLoaders({
  gridFile: async (filename) => (await readFile(`/var/proj-data/${filename}`)).buffer as ArrayBuffer,
});
```

`configureCrsLoaders` sets the loaders of the default engine, the one
`resolveCrs` and `@ifc-lite/geo/proj4` use. **It is one configuration per
process.** It replaces both loaders, returns the previous ones and starts the
default engine over: definitions and grids resolved under the previous loaders
are dropped (a transformer you already hold keeps working). A CRS resolved
before a grid loader was installed keeps the definition it got; resolve it
again to pick the grid up.

A host that needs different loaders side by side, such as a server handling
several tenants, makes an engine for each. An engine has its own loaders and
its own caches: what it resolves is not visible to the default engine or to
another engine, and theirs is not visible to it.

```ts
import { createCrsEngine, projCdnGridLoader } from '@ifc-lite/geo';

const online = createCrsEngine({ loaders: { gridFile: projCdnGridLoader() } });
const offline = createCrsEngine();                  // no loaders, no requests

const rd = await online.resolveCrs({ epsg: 28992 }); // datumShift 'as-defined' once the grid loads
const rdOffline = await offline.resolveCrs({ epsg: 28992 }); // 'helmert-approximation'
```

Keep an engine for as long as its loaders apply: it loads each grid once.

### Diagnostics

The engine reports what it worked around (a 7-parameter shift standing in
for a grid, a WKT it could not read, a position it refused) to a handler you
install. Without one it is silent; it never writes to the console itself.

```ts
import { configureCrsDiagnostics } from '@ifc-lite/geo';

configureCrsDiagnostics((message, cause) => console.warn(message, cause ?? ''));
```

### `egm96Undulation(latitude, longitude)`

Height of the EGM96 geoid above the WGS84 ellipsoid, in metres:
`ellipsoidal height = orthometric height + undulation`.

### `wellKnownCrsCode(name)`

The EPSG code (as a string, e.g. `'2056'`) an authoring tool's CRS label names, when it is
one of the explicit aliases `resolveCrs` accepts by name (`'CH1903+ / LV95'`, `'LV95'`,
`'Amersfoort / RD New'`, ...), else `undefined`. Exact labels only, case-insensitive; it never
guesses from coordinates. Synchronous, no network.

### `@ifc-lite/geo/proj4`

The definition-string layer underneath `resolveCrs` (`resolveProjection`,
`resolveProjectionOperation`, `reprojectPointToLatLon`,
`computeGridPointFactors` and others). It exists for a host that calls proj4
itself, as the viewer's globe placement does. A definition returned for a WKT
is a handle registered with the proj4 instance this package imports, so it is
only valid there. These functions use the default engine. Prefer `resolveCrs`.

### `@ifc-lite/geo/wkt`

Reads what a CRS WKT states without resolving it: its EPSG identifiers, axis
directions and units (`extractWktSpatialMetadata`), the horizontal part of a
compound CRS (`extractWktHorizontalCrs`) and its declared extent
(`extractWktBoundingBox`). No proj4 and no EPSG index.

## Accuracy

- **Datum shifts.** The engine uses proj4js and the bundled EPSG definitions.
  For EPSG:2000 it cannot apply the geographic offsets of EPSG:1447. For
  EPSG:9311 the definition lacks the sphere radius. Neither gives a map
  position. A diagnostics handler receives the reason.

  For the systems in the following table, a grid loader can supply the published grid. When it
  cannot, check `datumShift` before using a preview to set a position.

  | Region | CRS | Grid |
  |---|---|---|
  | Switzerland | LV03 (EPSG:21781) | CHENyx06 |
  | Netherlands | RD New (EPSG:28992, 7415) | RDNAPTRANS2018 |
  | United Kingdom | British National Grid (EPSG:27700) | OSTN15 |
  | Belgium | Lambert 72 (EPSG:31370) | BD72 to ETRS89 |
  | Germany | DHDN Gauss-Krüger zones 2 to 5 | BeTA2007 |
  | Austria | MGI Lambert and Gauss-Krüger | AT_GIS_GRID |
  | France | NTF Lambert zones | NTF to RGF93 |
  | Spain | ED50 / UTM 29N to 31N | SPED2ETV2 |
  | Portugal | Datum 73 (EPSG:27493) | D73 to ETRS89 |
  | USA | NAD27 / UTM 3N to 19N | NADCON5 |
  | Australia | AGD66, AGD84 / AMG | national grids |
  | Brazil | SAD69 | SAD69_003 |
  | New Zealand | NZGD49 / NZMG (EPSG:27200) | nzgd2kgrid0005 |

  The grids are other people's work, mostly under licences that ask for a
  credit. Show `PRECISION_GRIDS[code].attribution` (from `@ifc-lite/geo/proj4`)
  where positions rely on one. By the copyright tag of each file:

  | Licence | Grids derived from work by |
  |---|---|
  | CC BY 4.0 | NSGI (Netherlands), IGN Belgium, BEV (Austria), IGN Spain, DGT (Portugal), ICSM (Australia), Land Information New Zealand |
  | CC BY-SA 4.0 | IBGE (Brazil) |
  | Open Licence | IGN France |
  | BSD 2-Clause | Ordnance Survey (United Kingdom) |
  | CC0, public domain or free redistribution | swisstopo, NOAA (USA), AdV (Germany) |

  `datumShift` is `'as-defined'` when the CRS's own operation is in use
  (including a `TOWGS84` the WKT states itself),
  `'helmert-approximation'` when a shift substitutes for a grid or covers
  several regions, and `'grid-unavailable'` when no verified shift is available
  offline. The latter also covers systems without an independent reference.
  The viewer warns before applying an approximate position. For an
  approximate-datum CRS whose placement operation is supported (no missing
  downloadable or required grid, supported WKT axes, and within the effective
  CRS's catalogue area of use) and whose known error is at most 5 m,
  `georef fix` derives and writes the site position automatically with a
  warning. For datum-accuracy blockers (known error > 5 m, unknown accuracy,
  missing downloadable or required grid, `grid-unavailable`, unmapped
  compound CRS, or an EPSG-only placement probe failure), it withholds derived
  site coordinates by default; these can be overridden with
  `--accept-approximate-datum` (`acceptApproximateDatum: true` in the SDK) or
  resolved by `--allow-network` when a grid loads.
  Non-overridable blockers — unsupported WKT axes, WKT probe-availability
  failures, plausibility failures (such as positions outside the effective
  CRS's area of use), and permanently refused CRSs (`EPSG:2000`, `EPSG:9311`) —
  remain blocking with either `--accept-approximate-datum` or `--allow-network`.

  A warning about the offline comparison does not remove a projection from
  the renderer. For example, the New York survey-foot grid still uses the
  zero translation of EPSG:1188. A missing required grid still prevents
  strict placement.

- **Regional frames are treated as WGS84.** ETRS89, NAD83, GDA94 and similar
  frames are taken to coincide with WGS84. There is no coordinate epoch and no
  plate-motion model, so this is not a sub-decimetre transformation to a
  current WGS84 realisation. LV95 (EPSG:2056) and Lambert-93 need no grid for
  this reason, and carry this caveat.

- **Czech S-JTSK** has no usable single horizontal grid and always uses the
  7-parameter shift, about 1 m.

- **A WKT without a datum shift.** A WKT that declares a non-WGS84 datum
  without `TOWGS84` or a `BOUNDCRS` gets no shift, and a diagnostic is
  reported.

## Heights

**There is no vertical transformation.** `z` passes through `toWgs84` and
`fromWgs84` unchanged, so a height above the CRS's vertical datum (LN02, NAP,
NAVD88, ...) is still that afterwards. It is not an ellipsoidal height.

`egm96Undulation` interpolates a bundled 1 degree EGM96 grid. It is accurate to
well under a metre and exists to correct a gross placement error: without it a
model drawn at orthometric height sits 40 to 50 m under a globe's terrain in
Central Europe. **It is not a survey-grade vertical transform**, and EGM96 is
not the geoid any national height system is defined on.

## How a WKT is read

WKT goes through proj4's reader, `wkt-parser` 1.9 or later, with two
additions:

- **Parameters without a unit.** ISO 19162:2019 (section 9.3.4) says a map
  projection parameter that omits its unit is in decimal degrees if it is an
  angle, metres if it is a length and unity if it is a scale factor; PROJ
  reads it that way. `wkt-parser` would hand a bare angle to proj4 as radians,
  so a central meridian of 9 would become 9 radians. The engine adds the
  standard degree before parsing.
- **Refusal instead of a misplaced CRS.** For transverse Mercator, Lambert
  conic conformal, oblique stereographic and Mercator, a parse that lacks a
  parameter the method needs (a central meridian, a scale factor, a standard
  parallel) resolves to `null` with a diagnostic, rather than to a CRS on the
  wrong meridian. That happens when a WKT spells a parameter in a way the
  reader does not recognise.

WKT1 parameter names inside WKT2 (`central_meridian`, `latitude_of_origin`,
`scale_factor`) are read by `wkt-parser` itself since 1.7.0.

## License

MPL-2.0

## Source-to-target operations

`resolveTransformOperation(request, engine?)` uses the existing engine for a
source/target operation. It accepts `CrsInput` in each frame, including EPSG
URNs and OGC EPSG URLs. Projected file ordinates default to native CRS units;
set `horizontalUnit: 'metre'` for already normalized ordinates. Geographic
ordinates are degrees. `axisOrder` can explicitly select east/north or
north/east; otherwise readable WKT axes apply, then east/north is the default.

```typescript
import { resolveTransformOperation } from '@ifc-lite/geo';

const result = await resolveTransformOperation({
  source: { crs: { epsg: 7415 } }, // RD New + NAP compound
  target: {
    crs: { epsg: 28992 },
    vertical: { datum: 'EPSG:5709', unitToMetres: 1 },
  },
  requestedToleranceMetres: 0,
});
if (result.kind === 'supported') {
  const point = result.transform([121687, 487326, 12.75]);
  // [121687, 487326, 12.75]; identical horizontal CRS, no datum-grid pivot.
  console.log(point, result.operation);
}
```

`kind: 'refused'` carries an explicit reason. EPSG:7415 is split offline into
EPSG:28992 and EPSG:5709. Other compound codes require readable WKT components;
unknown compounds are refused rather than silently losing their height datum.
Both normalized frames, declared WKT or EPSG area bounds, actual definitions,
datum-shift verdicts and used grid names are included in serializable operation
metadata. Coordinates outside declared bounds, unavailable grid coverage or
non-finite projection results return `null`. Epoch-aware operations are refused;
grid byte digests are unavailable and explicitly recorded as `null`. The local
operation fingerprint is a description identifier, not an EPSG operation code
or a cryptographic artifact signature.

Vertical compatibility is strict by default: unknown heights, different datums
and different vertical units are separate refusals. Vertical coordinates remain
unchanged unless a cryptographically verified `verticalGrid` (`IFCG` v1) shift
pin is supplied. An explicitly requested
`verticalPolicy: 'context-preview-unconverted'` preserves source Z and records
`assumed-unconverted`, `trustedForAnalysis: false`, and `outputHeightReference`
with the original datum and unit. Persist the operation metadata with previews;
this permission does not authorize ordinary federation, trusted analysis or
export using an assumed target height reference.

`requestedToleranceMetres` is mandatory. Same-CRS axis/unit normalization avoids
a WGS84 round trip and has zero mathematical conversion error. Cross-CRS
conversion accuracy is currently unestablished, so strict resolution refuses it.
`accuracyPolicy: 'allow-unestablished'` permits explicitly acknowledged horizontal
work while retaining `conversionMetres: null`, `toleranceStatus: 'unestablished'`
and `trustedForAnalysis: false`. It never proves the requested tolerance.
Missing datum grids still refuse unless a known approximation is explicitly
allowed with `allowApproximate: true`. Source measurement accuracy is a separate
optional `sourceAccuracyMetres`; neither it nor conversion error estimates
resolve unknown vertical uncertainty.

The W03 Stage A control matrix is in
[`src/__fixtures__/operation-controls.json`](src/__fixtures__/operation-controls.json).
Its expected values come from independent native PROJ 9.9.0 `cs2cs` runs with
network disabled, rather than proj4js. Swiss LV95, German ETRS89 UTM32 and US
NAD83 survey-foot samples are checked at 1 m, 1 mm and 1 m respectively; the Dutch
compound sample checks exact same-frame normalization without grids. These are
sample residual limits, not accuracy bounds over the complete CRS area or an
endorsement of treating ETRS89/NAD83 as a modern WGS84 realization. Dutch
cross-datum work without RDNAPTRANS2018, unsupported compounds, epochs, and
unknown or mismatched vertical references have explicit refusal tests.

The bounded W03 Stage B comparison and additional southern, polar, dateline and
grid-dependent point controls are recorded in
[`worldwide-context.md`](../../docs/architecture/worldwide-context.md).
Those samples do not establish operation-wide accuracy, regional model coverage
or vertical conversion. Positive grid coverage requires the pinned local grid
and reports SKIPPED when that optional asset is absent.
