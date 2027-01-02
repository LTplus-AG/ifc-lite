# @ifc-lite/site-context

The site around a georeferenced Swiss building, as data: real terrain
(**swissALTI3D**), the cadastral **parcel** and the neighbouring
**buildings** (**swissBUILDINGS3D**), in one local frame stated in
**EPSG:2056 (LV95)** and **EPSG:5728 (LN02 heights)**, written as one
self-describing GLB. Headless (browser and Node). The viewer and the CLI build on
the same core.

```bash
npm install @ifc-lite/site-context @ifc-lite/geodata-ch
```

```ts
import { createSwissGeodata } from '@ifc-lite/geodata-ch';
import { buildSiteContext, encodeSiteContextGlb, decodeSiteContextGlb } from '@ifc-lite/site-context';

const doc = await buildSiteContext({
  centre: { x: 2_600_423, y: 1_199_521 }, // EPSG:2056, easting first
  radius: 150,                            // metres: the site is the square centre ± radius
  layers: ['terrain', 'parcel'],
  resolution: 'auto',
  geodata: createSwissGeodata(),          // injected: one rate limit, one cache
});
const glb = encodeSiteContextGlb(doc);    // Uint8Array, opens in any glTF viewer
const same = decodeSiteContextGlb(glb);   // the document again, exactly
```

From the command line: `ifc-lite site-context model.ifc --radius 300 --out context.glb --json`
(see the [CLI guide](https://ifclite.dev/docs/guide/site-context/)).

## Attribution is required

Every layer carries the `attribution` the data owners require, and the GLB carries
it too. The record shape belongs to site context and accepts the Swiss client's
existing attribution records without conversion. Source credits, terms URLs,
restrictions and review dates are preserved verbatim. A reviewed terms date is
not a grant of redistribution rights. **Show attribution wherever the context is shown.**

| Layer | Show | Terms |
|---|---|---|
| terrain | `© swisstopo` | swisstopo OGD: free use including commercial, source reference mandatory |
| parcel | `© Cadastral surveying (CS) and the cantons` | **Not verified.** The cantons own the data; the terms page geocat points to returned 404. Check the canton's terms before redistributing parcel geometry. The parcel layer always carries a `terms-unverified` issue saying so. |
| parcel (ÖREB link) | `© swisstopo` | ÖREB availability register, no restriction stated |
| buildings | `© swisstopo (swissBUILDINGS3D)` | swisstopo OGD, as terrain; the text comes from the `@ifc-lite/tiles3d` swisstopo preset |
| vegetation | `© swisstopo` | swisstopo OGD, as terrain. VECTOR25 hedges and tree rows, data status 1998-2006; lines without width or species, drawn as 1 m display ribbons |

The FSDI fair-use terms apply to every geo.admin.ch request.

## API

### Provider-neutral snapshots (format 2)

`encodeContextSnapshotGlb(snapshot)` and `decodeContextSnapshotGlb(bytes)` are
asynchronous codecs for a `ContextSnapshot`. They share the format-1 geometry
writer/reader. The decoder also normalizes legacy files conservatively through
`contextSnapshotFromSiteContext(document)`; the original synchronous Swiss APIs
and their format-1 output stay available.

```ts
import {
  contextSnapshotFromSiteContext, decodeContextSnapshotGlb, encodeContextSnapshotGlb,
  type SiteContextDocument,
} from '@ifc-lite/site-context';

async function exportGenericSnapshot(document: SiteContextDocument) {
  const snapshot = contextSnapshotFromSiteContext(document);
  const bytes = await encodeContextSnapshotGlb(snapshot);
  const inspected = await decodeContextSnapshotGlb(bytes);
  return { bytes, inspected };
}
```

The generic contract records:

| Field | Meaning |
| --- | --- |
| `frame` | ENU metre geometry, f64 origin, projected horizontal EPSG CRS or an unlocated local frame (`null`), and declared vertical CRS or `null` |
| `sources` | Stable source/provider/dataset identity, release, source frame, operation description/assumptions and original provenance |
| `sources[].rights` | Independent `allow`, `deny` or `unknown` declarations for display, analysis, export, offline use and caching |
| `layers[].coverage` | Source query coverage, extents and missing-data reasons, separately from the layer's geometry `complete` flag |
| `features[].sourceId` / `sourceObjectId` | References to an existing source record and its original object identity |
| `requiredCapabilities` | Currently `source-provenance` and `usage-policy`; unknown required capabilities are refused |

These codecs serialize declarations; they do not grant rights, reproject vertices,
convert height datums or verify source measurements. Hosts must establish permission
before using, displaying, caching or redistributing data. In particular, `usage-policy`
means the declarations are understood and preserved, not that a use was authorized.
Legacy conversion retains geometry and credits, marks upstream provider frames and
rights unrecorded/unknown, and never infers query coverage from an old `complete` flag.
The imported legacy document's frame is retained as the source frame; it is not
claimed to be the original upstream tiles' frame.

The target CRS is resolved with an isolated offline CRS engine and must be projected
in metres; geographic, non-metre and unresolved target CRSs are refused. Source
frames are declarations and may retain unknown units/axes. A preview with assumed
or unknown operations cannot claim numerical transformation accuracy. Identity
operations must match the target frame.

The viewer accepts both formats through its canonical model loader. Format 2
retains the declared frame, per-feature source identities, source declarations
and query coverage in the properties panel. It uses strict vertical compatibility
in either load order: no IFC shared-height assumption applies to these snapshots.
Assumed/unknown source operations are refused; use offline inspection to review
them until an explicit placement-preview capability is implemented. Explicit denials of any declared use refuse the whole file:
the viewer cannot yet enforce individual restrictions across downstream actions.
Unknown rights remain unknown and the panel asks users to check source terms.
Generic UVs do not enable Swiss imagery requests. Local frames can be opened alone;
they require declared horizontal and vertical CRSs before georeferenced federation.

Format 2 limits encoded input/output to 128 MiB and decoded geometry to 32 Mi
scalar elements across all feature occurrences. JSON validation bounds depth and
expansion, including repeated strings/keys; binary layouts, source references,
scene roles and numeric metadata are checked before a document is returned.
The supported graph is one untransformed root, layer groups and feature leaves;
skins, morph targets, animations, instancing extensions and unrepresented vertex
attributes are refused rather than silently dropped. Node Buffer inputs are
supported, including unaligned views. These are finite snapshot limits, not the
future streaming scene's residency budget.

CLI consumers: `site-context --format 2` opts into a generic export while the default
remains format 1; `site-context --inspect context.glb --json` reads either version
offline without creating output or consulting providers.

### `buildSiteContext(options): Promise<SiteContextDocument>`

| Option | Meaning |
|---|---|
| `centre` | `{ x, y }` in EPSG:2056. Outside the Swiss coverage → `SiteContextCoverageError`, before any request. |
| `radius` | Half the side of the square site, in metres (0 < r ≤ 5000). |
| `layers` | `'terrain' \| 'parcel' \| 'buildings' \| 'vegetation'`. |
| `resolution` | Terrain node spacing in metres, or `'auto'` (default): `max(0.5, extent / 500)` rounded up to 1/16 m, where `extent = 2 · radius`. That keeps the terrain near 501 × 501 nodes (≈ 250 000 vertices, 500 000 triangles): 200 m → 0.5 m, 500 m → 1 m, 1 km → 2 m. The rounding makes every node coordinate exact in float32, so chunk seams are bit-identical. Grids over 4 000 000 nodes are refused. |
| `subject` | `{ footprint?, egid?, egrid? }`: `egrid` takes the parcel by EGRID; otherwise the parcel is the one at the footprint's centroid, or at the centre. In the buildings layer the model's own building is marked `subject: true` (every object of it when the tiles split it, kept past the caps): the one whose `EGID` equals `egid`, else the one whose footprint overlaps `footprint` (EPSG:2056 rings, outer first) by at least `SUBJECT_MIN_OVERLAP` (0.5) of the smaller of the two areas. |
| `buildings` | `BuildingsOptions`: `reader` (default `readSwisstopoBuildings` of `@ifc-lite/tiles3d`), `fetch` and `cache` passed to it (the CLI's on-disk cache, the viewer's own), `release`, `maxRequests` / `maxBytes` (preset defaults 64 / 32 MiB), `tileCullMarginMetres` (preset 100 m), `dracoModuleOptions` (a browser's `locateFile` for `@ifc-lite/tiles3d/draco_decoder.wasm`), and the caps `maxFeatures` (5000) and `maxTriangles` (2 000 000). |
| `geodata` | A `SwissGeodata` from `@ifc-lite/geodata-ch` (or anything with its `elevationGrid`, `parcelById`, `parcelsAtPoint`, `oerebExtract`; the vegetation layer also needs `features`, and reports a `vegetation-unavailable` error without it). |
| `signal`, `onProgress`, `onLayer` | Abort; progress messages; each finished layer in document order. |

It also exports `summarizeSiteContext(doc)` (per-layer feature, triangle and
vertex counts, parcels with their ÖREB link, and for buildings the count,
how many have an EGID, the subject and its match, tile requests and bytes,
triangles per part), the constants `BUILDING_SET` and
`SUBJECT_MIN_OVERLAP`, and the error classes
`SiteContextCoverageError` and `SiteContextFormatError`.

### `swisstopoOnlyFetch(inner?)`, `isAllowedSwisstopoUrl(url)`, `SWISSTOPO_HOSTS`

The host allowlist the CLI and the viewer fetch through. `swisstopoOnlyFetch`
wraps a `fetch` so that any URL off `SWISSTOPO_HOSTS` (https, default port)
throws `SiteContextHostRefused` before it is sent, redirects are refused
(`redirect: 'error'`), and no credentials or referrer go out. Its result fits
both `@ifc-lite/geodata-ch`'s and `@ifc-lite/tiles3d`'s `fetch` option.

### The document

```text
interface SiteContextDocument {
  crs: 'EPSG:2056';
  verticalCrs: 'EPSG:5728';
  origin: [E0, N0, H0];          // whole metres
  originHeight?: { terrainHeight: number | null; reason?: string }; // what H0 is
  layers: {
    kind: 'terrain' | 'parcel' | 'buildings' | 'vegetation';
    features: {
      id: string;                // 'terrain:chunk:r0c1', 'terrain:skirt', 'parcel:CH…', 'building:egid:…' | 'building:egid:…:uuid:…' (EGID shared by several objects) | 'building:uuid:…' | 'vegetation:<VECTOR25 id>'
      ifcType: string;           // 'IfcGeographicElement' | 'IfcSite' | 'IfcBuilding'
      name: string;
      origin: [E, N, H];         // f64, EPSG:2056 / EPSG:5728
      mesh: {
        positions: Float32Array; normals: Float32Array; uvs?: Float32Array; indices: Uint32Array;
        parts?: { name: string; firstIndex: number; indexCount: number }[];  // buildings: 'roof', then 'wall'
      } | null;
      attributes: JSON;
      provenance: JSON;
      subject?: true;            // only on the model's own building
    }[];
    attribution: Attribution[];
    issues: { code: string; severity: 'info' | 'warning' | 'error'; message: string; count?: number }[];
    complete: boolean;
    provenance?: JSON;           // buildings: source, releases, conversion, requests, bytes, caps, subject match
  }[];
}
```

**Frame.** Local axes are identity to the CRS: x east, y north, z up, metres,
scale 1. A vertex's EPSG:2056 / LN02 coordinate is `feature.origin + position`,
added in f64. The document origin is the centre rounded to whole metres.
H0 is the terrain height nearest the centre, rounded, when terrain was read
(`originHeight.terrainHeight`); without terrain `originHeight.terrainHeight`
is `null` with a `reason`, and H0 is 0, a frame offset rather than a height.
Each feature has its own
f64 origin and float32 positions relative to it, which matches the viewer's
precision model (a per-mesh f64 origin plus relative-to-eye rendering). The
document defines the frame; the building model's map conversion does not. A
viewer places the context against the model through the model's own
georeferencing (federation spatial reference). Nothing here applies a model's
rotation or scale.

**Terrain.** The grid comes from `geodata.elevationGrid(bbox, { resolution })`
over the site square, widened outwards to whole multiples of the resolution.
The mesh is split into chunks of up to 128 × 128 cells, each its own feature
with its origin at its south-west node and H0. Normals come from central
differences over the whole grid, so shared edge vertices match exactly. UVs
span the whole terrain box (u east, v south; glTF's top-left origin), ready
for imagery draped later. A cell with a `NaN` corner is dropped and counted
(`terrain-nodata-cells`); nothing is filled in. The `terrain:skirt` feature
walls the outer edge down to the lowest height minus 5 m and adds a bottom,
so the terrain reads as a body. The building footprint is not cut out.
Attributes: `PredefinedType: 'TERRAIN'`, `part`, the resolution. Provenance:
the source tiles with URL, acquisition date, year and GSD, missing tiles, and
the vertical reference.

**Parcel.** Looked up with `parcelById` or `parcelsAtPoint`; every parcel
there is included (overlapping rights). The boundary is densified to about
1 m and built as a ribbon 0.3 m wide, each edge vertex 0.1 m above the
bilinear terrain under it. A vertex over missing terrain or outside the site
gets no height: the ribbon breaks there (`parcel-undraped-vertices`) and the
layer is incomplete. Attributes are laid out for a writer to emit
`Pset_LandRegistration`:

```json
{
  "Pset_LandRegistration": { "LandID": "<EGRID>", "LandTitleID": "<parcel number>" },
  "egrid": "…", "number": "…", "canton": "BE", "cadastralDistrict": "…", "realEstateType": "…",
  "area": 1234.5, "areaKind": "planar area of the returned geometry, computed; not the registered legal area",
  "sourceLayer": "ch.kantone.cadastralwebmap-farbe", "geoportalUrl": "…",
  "oerebExtractUrl": "https://…/extract/url/?EGRID=…", "oerebExtractPdfUrl": "…", "oerebSource": "federal-register"
}
```

A failed ÖREB lookup is an `oereb-lookup-failed` issue on the layer (which is
then incomplete), not a failed build.

**Buildings.** Read through the injected reader (default: the swisstopo
preset of `@ifc-lite/tiles3d`) for the WGS84 box that holds the site
square. Each building becomes one feature (`IfcBuilding`, named from its
object type and EGID), with its own whole-metre origin at its footprint
centre and lowest point, and float32 positions east-north-up.

- *Conversion chain, per vertex:* ECEF (as the reader returns it, f64) →
  geodetic longitude, latitude, height (`ecefToGeodetic`) → easting and
  northing with `@ifc-lite/geo` (`fromWgs84` of EPSG:2056; its datum shift
  is the exactly defined CHTRS95 → CH1903+ translation, no grid) → height
  taken **as stored, as LN02**. That last step rests on an observed property
  of the dataset, not on 3D Tiles: the tiles store Swiss national heights in
  the slot meant for ellipsoidal height (release 20260520: every building
  top equals its `DACH_MAX` to 0.01 m, tile centres sit at ellipsoidal
  height 0; a true ellipsoidal height would be about 50 m higher). No geoid
  correction is applied. A guard compares every top with `DACH_MAX`: more
  than 0.05 m apart is a `buildings-height-check` warning, more than 1 m an
  error that marks the layer incomplete, since it means the dataset changed.
  `@ifc-lite/geo` applies the datum shift at height 0 whatever height it is
  given; at Swiss heights a full 3D shift would move points by about 2 cm,
  below the dataset's accuracy. In the tests, the recorded Bern buildings
  land within 1 cm of an independent implementation of swisstopo's rigorous
  formulas applied to their batch-table longitude and latitude.
- *Mesh:* the tiles store every face twice (identical copies) and the faces
  where a wall solid meets its roof solid once in each material with
  opposite winding. Copies are kept once and those interface faces left out
  (`buildings-repeated-faces`, `buildings-interior-faces`, counted). Winding
  is made consistent across every edge two triangles share (1 mm weld), and
  each connected piece is turned so its area-weighted normals point away
  from the building centre (for a closed piece, positive volume). Normals
  are recomputed flat from the final winding. The result renders
  single-sided and casts shadows. Roofs are closed slabs about 0.2 m thick
  in the data, so a slab underside correctly faces down; every roof triangle
  open to the sky faces up.
- *Parts:* triangles in the red material (roof) come first, then the beige
  (walls, including the base and some non-vertical area), named in
  `mesh.parts`. A group without a colour goes to `wall` and is counted.
- *Attributes* in `IfcLite_SiteContextBuilding` (`BUILDING_SET`): `EGID`,
  `UUID`, `ObjectType`, `TotalHeight` (`GESAMTHOEHE`), `RoofMin`,
  `RoofMax`, `TerrainPoint` (`GELAENDEPUNKT`), `DatasetRelease`,
  `SourceTile`. A column the tile lacks is `null`: Bern, Zürich and Uri tiles
  carry EGID and heights, Geneva and Ticino tiles do not. The layer counts
  them (`buildings-missing-egid`, `buildings-missing-heights`). Provenance
  per feature: release, tile, feature id, tileset chain, measured top and
  the height check.
- *Clipping:* a building is kept, whole, when its footprint (the convex hull
  of its vertices in the lowest quarter of its height) touches the site
  square. `maxFeatures` and `maxTriangles` cap the layer nearest the centre
  first, the subject always kept; a cap is a `buildings-truncated` issue and
  makes the layer incomplete.
- *Subject:* see the `subject` option; the match (`egid`, or `footprint`
  with the overlap and threshold) is in the feature's and the layer's
  provenance, and `buildings-subject-matched` / `buildings-subject-not-found`
  say what happened. The subject is never removed.
- *Reader issues* are grouped by kind (`tiles-http-404`,
  `tiles-missing-attributes`, …) with a count and example URLs; a truncated
  read is `buildings-read-truncated`. Either makes the layer incomplete
  when the reader says the read was not complete.

**Vegetation.** VECTOR25 hedges and tree rows (`ch.swisstopo.vec25-heckenbaeume`)
read with `geodata.features` for the site square, each line drawn as a 1 m
ribbon 0.1 m above the terrain, with joins on the outside of every bend
(a closed line's start corner included). The source has no width, species or
height, so nothing else is inferred. A ribbon segment or bend join is left
out when any of its corners would fall outside the site square: a hedge
running parallel to the boundary less than half the ribbon width (0.5 m)
inside is not drawn, one exactly 0.5 m inside is. That is intended and is
not counted: the layer stays `complete: true`, since the square itself is
the request. `complete` turns false, with an issue, when:

- the client has no `features` lookup (`vegetation-unavailable`) or the
  feature query failed (`vegetation-fetch-failed`); the layer then has no
  features;
- the feature query was truncated (`vegetation-truncated`);
- the elevation grid could not be read (`terrain-fetch-failed`), even when
  there are no hedges on the site;
- there was no terrain to drape on (`vegetation-not-draped`);
- ribbon segments or bend join tips lie over missing terrain, so those
  pieces are left out (`vegetation-undraped-segments`,
  `vegetation-undraped-joins`); no height is filled in;
- a feature was not a usable line (`vegetation-unsupported-geometry`);
- the triangle budget ran out (`vegetation-triangle-cap`).

**Honesty rules.** A layer that could not be completed has `complete: false`
and says why in `issues`. Nothing is substituted: no fallback heights, no
guessed parcel. Attribution travels with each layer. A site where the
provider has no terrain at all is refused with `SiteContextCoverageError`.

## GLB format (version 1)

Version 1 gained three optional fields with the buildings layer. Files
written before them decode exactly as before, and a reader that ignores them
still gets every triangle, so the version did not change.

One glTF 2.0 binary that also opens as plain geometry in any glTF viewer.

- **Scene.** A root node `site-context`, one child node per layer (named by
  kind), and under it **one node per feature**, named by the feature name.
  A feature with a mesh has one mesh with one triangle primitive: `POSITION`
  (float32, with min/max), `NORMAL`, optional `TEXCOORD_0`, `uint32`
  indices, and a plain per-layer material (the parcel is double-sided).
- **Axes.** glTF is Y-up. The site frame maps as
  `(x, y, z)_glTF = (east, up, −north)`, the same Z-up → Y-up turn the viewer
  applies to IFC. Negation is exact.
- **Node translation** = feature origin − document origin, in glTF axes. No
  precision is lost: the two f64 origins are within a factor of two of each
  other, so their difference is exact (Sterbenz), and `JSON.stringify` writes
  each double in its shortest round-trip form, which parses back to the same
  double. The absolute feature origin is also stored in the node's extras.
- **`asset.extras.ifcLiteSiteContext`**: `formatVersion` (1), `crs`,
  `verticalCrs`, `origin`, `originHeight` (optional), `axes`, and per layer `kind`, `attribution`,
  `issues`, `complete`, `node` (the index of its group node) and, when the
  layer has one, `provenance`.
- **Feature node `extras.ifcLiteSiteContext`**: `id`, `ifcType`, `name`,
  `origin`, `attributes`, `provenance`, and `subject: true` on the subject
  building's objects only.
- **Mesh `extras.ifcLiteSiteContext.parts`** (buildings): the named index
  ranges of the mesh's single primitive, `[{ name: 'roof', firstIndex,
  indexCount }, { name: 'wall', … }]`, contiguous and covering every index.
  To style roofs and walls differently, draw each range with its own
  material; a plain glTF viewer draws the whole building in the layer's
  grey. The buildings material is single-sided.

`decodeSiteContextGlb(encodeSiteContextGlb(doc))` reproduces `doc` exactly,
mesh arrays and parts included. A file without the extras, of another
format version, or with parts that do not tile the index buffer, is refused
with `SiteContextFormatError`.

## Tests

`pnpm test` runs against a synthetic geodata client with analytic terrain (a
plane and a paraboloid): heights at nodes, chunk seams, skirt closure, missing
data, counts against the resolution rule, parcel draping, the frame (a known
EPSG:2056 point recovered to sub-millimetre) and the GLB round trip. The
buildings tests read two recorded swisstopo leaf tiles (Bern with EGID and
heights, Geneva without; recorded in `@ifc-lite/tiles3d`'s fixtures) through
its public reader with a stub fetch, and exact synthetic prisms (a box and an
L) through a stub reader: frame, heights, the roof/wall split, winding and
normals, subject matching, clipping, caps and the GLB round trip. No
network. `pnpm smoke:live [radius]` (after building this package and
`@ifc-lite/geodata-ch`) builds a site against the live services and reports
requests, bytes and timing. `node scripts/live-smoke-buildings.mjs [radius]`
(after building this package, `@ifc-lite/geo`, `@ifc-lite/geodata-ch` and
`@ifc-lite/tiles3d`) reads the buildings around the Bundesplatz in Bern
(300 m), marks the Parliament Building as the subject by its register EGID,
cross-checks its position against the building register, and keeps the
tiles on disk so a re-run sends no tile requests. Both are opt-in and never
run in CI.

### Provider planning

The viewer's context action uses `planContext` before the Swiss service adapter.
It accepts finite WGS84 bounds and requested layer kinds. The default catalog
contains only the existing Swiss services; this does not add worldwide data.
Injected catalogs are strictly validated declarative JSON, limited to 64 datasets,
16 coverage bounds per dataset and 256 KiB. Planning caps partitions at 4096 per
layer and choice occurrences at 8192 across the request. Runtime adapter IDs and
operation capabilities must be explicitly admitted; descriptors never import code.

Plans retain catalog, provider, dataset, adapter and source revisions, source
frames, attributions, use policies and scoped endpoint/credential declarations.
Ordering is deterministic: explicit dataset preference, placement confidence,
priority, acquisition date, expected work and stable identity. Each geographic
patch retains ordered fallback choices. A catalog envelope never acts as decoded
coverage or a replacement mask, so a partial regional source cannot erase a
valid baseline alternative. Per-layer gaps distinguish no source, explicit
no-data, unknown or hinted coverage, missing capabilities/credentials and rights.
Health is preserved separately and cannot silently change a selected source.

Swiss releases remain `null` for mutable services, explicitly reported as
`unversioned-source`; the adapter preserves existing source defaults, LN02 height
handling and EGID matching. These plans do not promise immutable retries for live
services. Dated releases can be supplied by an admitted descriptor where supported.
Regional coverage and rights still need real provider qualification; planning an
injected descriptor does not qualify it or grant its requested permissions.

### Regional provider pilot

`fetchThreeDBagBuilding({ bagId, signal, fetch })` requests one explicit 3DBAG
building, bounded to one request and 2 MiB, and returns CityJSON bytes plus trusted
source attribution/rights declarations. It preserves the API's EPSG:7415
(RD New + NAP) declaration, Building/BuildingPart hierarchy and original vertices.
The shared Rust decoder still owns geometry. A trusted host can pass these
source declarations to `contextSnapshotFromCityModel`; ordinary local files keep
unknown rights by default. Host declarations never come from arbitrary file
attributes.

`fetchThreeDBagArea({ bounds, requireAll, signal, fetch })` accepts an RD New bounding box
at most 2 km on either side. By default it clips the query to the publisher's collection
envelope. Coverage inside that envelope is a hint. Empty responses have unknown
coverage, including when the query crosses the source boundary.

The adapter starts with the exact bounding box and follows advancing pages.
If the first response advertises more rows than fit in the request budget, it
samples the four exact quadrants in a fixed order and alternates their cursors.
This distributes a capped request across the study area. A first page
exceeding its cap can retry the same window once at 25 rows. A 429 or 5xx stops further requests. Already
admitted pages remain available as partial coverage, and caller cancellation
rejects the entire query.

With `requireAll: true`, a bounding box partly or entirely outside the collection envelope
fails before any network request. This and other failures that would leave buildings out
start with `THREE_D_BAG_AREA_INCOMPLETE`. If the service reports more matches
than 20 requests can return (2,000), it fails after the first request. Buildings without LoD2.2 geometry and counts
that cannot be verified are still only reported.

The ceilings are 20 requests and 16 MiB of decoded response data charged
across the query, 2 MiB per decoded page, 30 seconds per request, and 60 seconds
overall. Each assembled page is capped at 3 MiB, 80,000 vertices, 512 CityObjects
and 80,000 boundary references or lists. The assembled query is capped at 16 MiB,
500,000 vertices, 4,000 CityObjects and 400,000 boundary references. The
adapter also budgets the snapshot work of source attributes, hierarchy, and
per-surface provenance with the snapshot's own allowance for each CityObject, leaving
headroom for query and source declarations.
The reader stops admitting data at the applicable byte cap. The browser may
buffer chunks before it observes cancellation.

Each output CityJSON document keeps its own source transform. Decode each
through the shared Rust decoder and combine the output in RD New + NAP.
BAG IDs deduplicate whole parent records across quadrants, including their
parts. Conflicting part membership is explicit partial coverage. Parts use
LoD2.2 and parent footprints are excluded from the mesh. Carry decoder
refusals forward when writing the snapshot.

The receipt records admitted pages, charged bytes, and each query window's
bounds, cursor completion and observed counts. The source publishes a live,
unversioned API. Requests use `no-store`; the adapter adds no response or
tile cache. Reuse an attributed frozen snapshot when repeatability is
required and its source policy permits offline reuse. Hosts can offer an
explicit alternative source when nothing is drawable.

`prepareBasemapContext` always refuses snapshot preparation before fetching:
current published service terms prohibit the persistent source storage used by
the canonical viewer path, and emitted tile heights are unverified. The internal
regional catalogs keep unavailable layers and unversioned releases explicit.
See the [worldwide context architecture](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/architecture/worldwide-context.md)
for primary sources, codec/CORS findings and unresolved engineering controls.

### Frozen offline rendered snapshots

`freezeContextSnapshot(glbBytes)` validates a self-contained revision-2 GLB and
returns a version-1 content-addressed manifest. Store the original GLB alongside
`JSON.stringify(manifest)`. `verifyFrozenContextSnapshot(glbBytes, manifestJson)`
checks the SHA-256, byte length and every manifest declaration against the decoded
GLB before returning the snapshot. Reordering JSON object keys is harmless;
changes to frame, source releases/operations/rights, coverage or replay claims
are rejected. The digest checks integrity, not publisher identity or authenticity.

Every source must explicitly allow `export`, `offline` and `cache`. Unknown or
denied permissions and legacy files without source rights are refused. The
manifest preserves original source IDs, provenance, rights, operation declarations,
coverage, attribution and issues. It never upgrades rights or query completeness.
`replay.packageComplete` means the geometry/metadata bytes are self-contained;
a layer's source query may still be partial or unknown.

This contract replays frozen rendered geometry and metadata only. It does not
reconstruct source queries or reproduce raw coordinate transformations, even if a
source mentions an unavailable grid or unknown operation. Images, textures,
external/data-URI buffers and unsupported GLB chunks are refused; they are not
silently omitted from a supposedly complete package. Credential fields and signed
or credential-bearing URLs are also refused. Ordinary provenance/terms links
remain citations, never replay dependencies. Freeze/verify perform no network I/O
and projection admission uses the existing isolated offline engine.

Bounds are 128 MiB GLB, 16 MiB GLB JSON, a conservative 1 MiB serialized manifest,
128 JSON nesting levels and bounded structural/validation work. Inputs are owned
before asynchronous hashing to prevent caller mutation from changing the bytes
being verified. This is a GLB-plus-manifest contract, not another archive format.

### Bounded elevation source windows

`readElevationWindow` reads a finite pinned public Copernicus DSM tile window.
It returns source pixel centres, signed angular spacing, original EGM2008 heights,
a nodata mask and explicit quality/rights metadata. It does not create a terrain
mesh or convert height datums. Outside-source, dateline, polar, changed-source
and budget gaps are explicit. Browser callers can select
`transport: { kind: 'service', endpoint: '/api/context/elevation' }` to use the
opt-in server relay, retaining upstream source provenance and range/pin checks.
The viewer worker uses this same-origin route, or `VITE_ELEVATION_SERVICE_URL`.
The server enables it with `IFC_LITE_ELEVATION_RELAY=1`; the current browser
adapter requires a deployment without service bearer authentication. Service
URLs require HTTPS (local development allows localhost HTTP). No credentials
or custom request headers are forwarded. See the
[worldwide context architecture](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/architecture/worldwide-context.md).


City-model admission currently recognizes `Building` and `BuildingPart` as the
buildings layer, and `TINRelief` as terrain. Other source classes, including
bridges, roads, water bodies and generic objects, are explicitly refused rather
than mislabeled as terrain. A mixed file containing an unsupported class is
refused as a whole; no hierarchy or geometry is silently pruned.

The elevation provider also supports an operator-prepared global pin catalog:
`readElevationMosaic({ bounds, catalog: 'service', transport: { kind: 'service',
endpoint: '/api/context/elevation' } })` requests only the bounded AOI subset.
Catalog discovery and all tiles share aggregate network/decode budgets and one
deadline. The adapter preserves independent lattices, nodata and explicit missing
partitions. It never invents ocean elevations or welds unqualified seams.

`prepareElevationSnapshot` is shared by the viewer and finite CLI materializer;
the host injects the existing Rust height-grid boundary and decoder version.
This keeps geometry in Rust and avoids separate CLI/browser projection paths.
Actual received terrain triangles may replace compatible complete terrain;
partial, incompatible, hidden or removed alternatives preserve/restore baseline.

## Dutch contextual surfaces

Pass RD New (EPSG:28992) bounds as `[west, south, east, north]` in metres to
`readBgtContext({ bounds, signal })`. It accepts an optional fetch
implementation for tests or alternate hosts.

- BGT returns active water, road, bridge, and tree features with their original
  2D coordinates, rings, feature IDs, local IDs, and versions. Clip full rings
  to the requested area as needed. Inspect `gaps` before using the returned
  partial coverage. The rolling API does not guarantee a common revision
  across pages. BGT elevations stay null. Canal levels and bridge deck heights
  require independent input. Grade comes from the signed BGT relative level,
  with zero at grade; it carries no NAP height.
  Tree points are symbols with unspecified heights and crown dimensions.
  PDOK accepts CQL2 filtering on `eind_registratie`. If a service rejects the
  filter, the adapter tries the unfiltered query once and applies lifecycle
  checks locally in either case. Collections run concurrently with independent
  budgets. The request accepts up to 2 km per side. Roads and trees can run
  in up to 16 spatial windows each with stable registry-ID deduplication.
  Water and bridge parts retain a single query each. There are up to eight
  100-feature pages per window, 60 requests per subdivided collection, a
  shared 15-second deadline and 16 MiB of decoded JSON allocations. Dense
  or unavailable collections retain explicit
  partial gaps. The direct API uses normal HTTP cache freshness and exposes
  response timestamps; the adapter keeps no private result cache.

The worldwide catalogue lists the BGT tree points. Its discovery bands follow the
Dutch national map sheets and are hints; the collection results decide what is
covered. The offline Amsterdam fixture preserves six captured OGC API pages for a
200 m canal block.
With spatial subdivision, a 900 m Rotterdam query returned 2,312 distinct active
features. Road and tree windows closer to the centre run first; the road budget
produced localized gaps while water, trees and bridge parts kept their results.

### Current Dutch building footprints

`readDutchBagFootprints({ bounds, signal, fetch })` queries
Kadaster via PDOK in RD New using the same bounds as the 3DBAG area reader.
The records preserve closed Polygon and MultiPolygon rings, including holes, for
buildings that stand: in use or not, under conversion, or with a demolition permit that
is not used yet. Elevations are unknown.

The reader allows eight 250-record pages, 4 MiB of decoded response body,
120,000 ring positions and 12 seconds for the query. Browser requests respect
publisher HTTP freshness. The adapter adds no persistent or cross-query cache.
Kadaster BAG via PDOK is marked Public Domain Mark 1.0. Carry the returned
source descriptor into the footprint display and attribution.

### French buildings and terrain

`fetchFranceContext({ bounds, layers, signal, fetch })` reads IGN BD TOPO buildings
and RGE ALTI terrain from the Géoplateforme for a rectangle in Lambert-93 metres
(EPSG:2154) with sides of 4 to 2,000 m. Heights are IGN69 (EPSG:5720). The result is a
provider-neutral snapshot. Both datasets are published under the
[Etalab open licence 2.0](https://www.data.gouv.fr/pages/legal/licences/etalab-2-0).
The catalogue coverage is a hint: the box reaches into neighbouring countries,
where the service returns nothing.

`fetchFranceStreetscape({ bounds, layers, signal, fetch })` reads IGN roads and water
surfaces for the same kind of rectangle, and the city's inventoried trees in and right
beside Paris. Each returned layer credits the newest update among its features, as the
licence asks.

### Berlin official buildings and terrain

The worldwide catalogue lists both Berlin datasets under provider ID `berlin`.
Dataset and adapter IDs are `berlin-lod2` for buildings
and `berlin-dgm1` for terrain. The catalogue envelopes are planning hints. The
live LoD2 inventory and DGM validity mask determine coverage inside a request.

Run `fetchBerlinLod2({ bounds, signal, fetch })` and
`fetchBerlinDgm1({ bounds, signal, fetch })` in a disposable worker. Both accept
a positive [west, south, east, north] rectangle in EPSG:25833 metres with sides
up to 1 km. Pass each LoD2 page to the shared WASM CityGML parser with preferred
LoD `'2'` through `berlinLod2Snapshot(result, parseCityGml)`. For DGM, pass
`result.bytes` to the WASM height-grid builder and use
`contextSnapshotFromCityModel(model, result.source)`. Apply the result's
coverage to the terrain layer and propagate its completeness and decoder
diagnostics. A null grid or empty building result lets the host keep other
layers available. On supersession, abort and terminate the worker to interrupt
synchronous WASM work as well as network and inflate work.

Both sources use ETRS89 / UTM zone 33N (EPSG:25833) and DHHN2016 normal heights
(EPSG:7837). The Berlin CityGML compound declaration is verified before mesh
admission. Supply a compatible IFC height before overlaying; a projected
horizontal CRS alone does not establish the IFC's vertical reference. See
[Berlin provider evidence](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/berlin-context.md).

### Montréal official buildings and terrain

For code that uses this package. The Site context panel in the IFClite viewer does not offer or
request these sources. Only a context source file that names one makes the viewer ask
`donnees.montreal.ca`.

The worldwide catalogue lists both Montréal datasets under provider ID `montreal`.
Dataset and adapter IDs are `montreal-lod2` for 2020 CityGML 2.0 LoD2 buildings
(Outremont, Ville-Marie, Côte-des-Neiges–Notre-Dame-de-Grâce) and `montreal-mnt`
for the 2015 bare-earth MNT TIN archives. Both sources are adapted from Ville de
Montréal via Données Québec under [CC BY 4.0](https://www.donneesquebec.ca/licence/#cc-by).
Because the portal download URLs return HTTP 302 redirects to signed GCS URLs without
CORS headers on `HEAD`, both catalog descriptors carry `status: 'degraded'` and require
`montreal-download-transport` (the same precedent as Vienna's `vienna-download-transport`)
so direct browser planning does not silently fail until a same-origin transport exists.

Run `fetchMontrealLod2({ bounds, expectedVerticalCrs, signal, fetch })` and
`fetchMontrealMnt({ bounds, expectedVerticalCrs, signal, fetch })` in a disposable
worker. Both accept `[west, south, east, north]` in NAD83(CSRS) / MTM zone 8
(`EPSG:2950`) metres up to 1 km per side and preserve CGVD28 heights (`EPSG:5713`)
without conversion. Pass cropped LoD2 pages to the shared WASM CityGML parser with
preferred LoD `'2'` through `montrealLod2Snapshot(result, parseCityGml)`, and pass
`fetchMontrealMnt` grid bytes to the shared WASM `buildHeightGridBytes` mesher.

LoD2 archives use bounded HTTP Range reads (`credentials: 'omit'`, `redirect: 'error'`)
to inflate the leading `.gml` member without downloading bundled textures; truncated
ranges, uncovered boroughs and missing TIN cells are reported honestly as partial
coverage. Any foreign CRS or non-CGVD28 datum (including CGVD2013 `EPSG:6647`) is
refused explicitly.

### Prague official buildings and terrain

For code that uses this package. The IFClite viewer does not offer or request these sources.

The worldwide catalogue lists both Prague datasets under provider ID `ipr-praha`.
Dataset and adapter IDs are `prague-lod2` for IPR Praha photogrammetric 3D
buildings (128 SM5 CityGML 2.0 sheets with pitched `lod3MultiSurface` roofs) and
`prague-dtm` for bare-earth LiDAR `TINRelief` terrain (132 SM5 single-GML ZIP
sheets). Both sources are published by IPR Praha under
[CC BY 4.0](https://geoportalpraha.cz/en/data-and-services/open-data) with
required credit `data base © IPR Praha`. Because sheet downloads on
`www.arcgis.com` return HTTP 302 redirects on `GET` and omit `Range` from
`Access-Control-Allow-Headers` on `OPTIONS` preflight, both descriptors carry
`status: 'degraded'` and require `prague-download-transport` (the same
precedent as Vienna's `vienna-download-transport` and Montréal's
`montreal-download-transport`) so direct browser planning does not silently fail
until a same-origin transport exists.

Run `fetchPragueLod2({ bounds, expectedVerticalCrs, signal, fetch })` and
`fetchPragueDtm({ bounds, expectedVerticalCrs, signal, fetch })` in a disposable
worker. Both accept `[west, south, east, north]` in S-JTSK / Krovak East North
(`EPSG:5514`) metres up to 1 km per side and preserve statutory Baltic 1957
(`Bpv` / `EPSG:8357`) heights without conversion. Pass cropped building pages to
the shared WASM CityGML parser through `pragueLod2Snapshot(result, parseCityGml)`
with preferred LoD `'3'` or unset (unlike Montréal's `'2'`, IPR Praha's live
`BD3_*` sheets carry `lod3MultiSurface` / `lod3Solid` geometry rather than LoD2),
and pass `fetchPragueDtm` grid bytes to the shared WASM height-grid builder.
Explicit foreign CRS or vertical datum declarations are refused fatally.

`readBerlinStreetscape({ bounds, layers, signal, fetch })` reads the official
Berlin road, water, bridge and street tree inputs for a WGS84 rectangle up to
500 m per side. It reports coverage for each requested layer. These 2D source
locations and shapes are display inputs. The result carries no terrain or
bridge deck elevations.

## Helsinki city context

`HELSINKI_CONTEXT_CATALOG` contains the terrain descriptor. Pass it to
`planContext` with adapter `helsinki-v1` enabled. Geographic bounds are discovery hints. Native requests use
`loadHelsinkiTerrain(bounds, signal?, fetch?)` with
`[minE, minN, maxE, maxN]` in ETRS-GK25 metres (EPSG:3879) and preserve
N2000 heights (EPSG:3900). Run it and the existing height-grid mesher in
the caller's worker. The result gives the first sample's centre, signed
steps, dimensions, Float32 height samples and a byte mask where 1 means
missing. Pass valid samples through to the mesher and keep baseline
coverage when a grid is partial or the provider returns a gap. Valid zero
and negative heights are retained. N2000 heights require an independently
placed IFC model in a compatible vertical datum.

The source is the City of Helsinki 2021 1 m elevation model via
[WCS](https://avoindata.suomi.fi/data/en_GB/dataset/0cecd391-1461-4246-b119-02069ca18177/resource/ff0231c8-9281-4405-8e5a-addf5b2151f5).
Attribute the City of Helsinki, link [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
and indicate cropping, sampling or other modifications when sharing.
The GeoTIFF declares the horizontal frame while the official dataset
declares N2000. The capability and coverage requests accept anonymous CORS
requests. The adapter uses one bounded WCS coverage request with omitted
credentials and redirects refused. It asks the server for a coarser grid
when needed. The server's coarse resampling method is unqualified.
The caps are 1,000 m per requested side, 253,009 samples, 8 MiB response
body, 8 MiB padded TIFF blocks, 256 TIFF blocks and a 15 s deadline.
A single AOI grid avoids overlapping tile samples. The service is mutable
and the tested responses supplied neither ETag nor Last-Modified, so the
adapter bypasses the HTTP cache and stores no reusable payloads.

### Qualification

Checked against the live service on 16 December 2026. A 100 m grid on the
Suomenlinna shore ranged from −5.14 to 9.45 m, and an open-water grid was all
valid zeros. Treat these water values as source elevations without
assuming a shoreline mask, surveyed bathymetry or a water-level model.
On rock in Munkkiniemi, the closest grid
sample to [NLS benchmark 44444](https://tiedostopalvelu.maanmittauslaitos.fi/tp/julkinen/lataus/tuotteet/kiintopisterekisteri/pistekortit/4/44444-MML-kiintopistekortti.pdf)
was 20.28 m versus 20.848 m for the N2000 bolt. PROJ converted its
published ETRS-TM35FIN position to E 25492766.59, N 6676788.68.
The registry lists approximate horizontal positioning and a lost mark,
and the recorded height is for the bolt. This is a frame screening
check without a survey-grade error bound.

### Municipal vectors

`loadHelsinkiVectors(layer, bounds, signal?, fetch?)` reads the official
building outlines (`buildings`) and street-area polygons (`roads`)
in native 2D, EPSG:3879.
These sources carry no vertical placement. The city WFS uses anonymous
CORS, and its [open-data policy](https://www.hel.fi/en/decision-making/information-on-helsinki/maps-and-geospatial-data/make-better-use-of-geospatial-data/open-geographic-data)
requires City of Helsinki credit under CC BY 4.0. The loader checks the
response CRS, admits up to 400 features and 100,000 points in a 4 MiB
body, sorts by the stable city field and preserves provider feature IDs.
Each call has a 15 s deadline. Browser HTTP caching uses
revalidation. The tested WFS replies provided no ETag or Last-Modified.

The city's water polygons are larger than that body limit, so the reader leaves
them out. Take the shoreline from another source.

## Dutch terrain

`loadDutchTerrain({ bounds, signal, fetch })` returns a format 2 snapshot in RD New
(EPSG:28992) with NAP heights (EPSG:5709), which are not converted. Pass
`[west, south, east, north]` in metres, 4 to 1,200 m per side. The terrain is the bare-earth
model AHN4, read with one request from PDOK's
[coverage service](https://service.pdok.nl/rws/ahn/wcs/v1_0?SERVICE=WCS&REQUEST=GetCapabilities),
which answers browsers directly and averages the 0.5 m source to whole metres, at most about
400 samples per side. A request is limited to 15 seconds.

AHN has no ground under buildings and on water. Gaps of up to 100 m with ground on both sides are
interpolated and listed as `ahn-ground-interpolated`; wider ones and land outside the Netherlands
stay open and are listed as `ahn-ground-missing`. The data is CC0 1.0 and needs no credit; the
layer still names the source.

## Austrian terrain

`loadAustriaTerrain({ bounds, heights, signal, fetch })` returns a format 2 snapshot in EPSG:3035.
The published heights are EVRF2000 Austria (EPSG:9274, the default). Pass `[west, south, east, north]`
in metres, 4 to 1,200 m per side. The terrain is the
[1 m bare-earth model](https://www.bev.gv.at/Services/Produkte/Digitales-Gelaendehoehenmodell/ALS-Hoehenraster.html)
of the Bundesamt für Eich- und Vermessungswesen (BEV), series 15.09.2025. Its files hold 50 by 50 km
and up to 8 GB each, so the reader only asks for byte ranges: the file's index and the 512-sample
blocks that touch the area, from every file the area reaches. Areas up to 400 m per side are read at
1 m, up to 800 m from the 2 m overview and larger ones from the 4 m overview. One load is limited
to 48 requests, 12 MiB and 30 seconds. Land the model does not hold stays open and is listed as
`bev-ground-missing`.

EPSG:3035 is an equal-area grid of Europe. In Vienna its north is about 5° off true north, so place
the snapshot with a map projection and not with a shift.

Austrian projects mostly use Trieste heights (EPSG:5778), and in Vienna Wiener Null (EPSG:8881). With
`heights: 'EPSG:5778'` or `'EPSG:8881'` the reader converts the terrain with the BEV's own
[Höhen-Grid](https://www.bev.gv.at/Services/Produkte/Grundlagenvermessung/Hoehen-Grid.html) of 07.02.2012, the grid of
[EPSG:9275](https://apps.epsg.org/api/v1/Transformation/9275): EVRF2000 height minus grid value is the Trieste height. The values run from
-0.49 m to +0.20 m, and the BEV states an accuracy of 5 cm (1 sigma). Wiener Null is defined as 156.68 m above the zero of
the Trieste heights. The grid is one file of 1.4 MB for the whole country, read once per load from `data.bev.gv.at`. Ground
where it has no value stays open (`bev-ground-missing`), and without the grid there is no terrain: nothing is approximated.
The conversion is the source's `operation` and the issue `bev-heights-converted`.

### Vienna building blocks

`fetchViennaBlocks({ bounds, heights })` reads the City of Vienna's block model
(`ogdwien:FMZKBKMOGD` on `data.wien.gv.at`, CC BY 4.0) directly in EPSG:31256 up to
1.5 km per side. Heights default to Wiener Null (`EPSG:8881`) and can be shifted by
the defined 156.68 m to Trieste heights (`EPSG:5778`, issue `vienna-heights-converted`).

Terrain and grid are CC BY 4.0; show the credits of the layer with their links and the licence.

## England terrain

`loadEnglandContext({ bounds, signal, fetch })` returns a format 2 snapshot in
British National Grid (EPSG:27700) with heights in Ordnance Datum Newlyn (EPSG:5701). Pass
`[west, south, east, north]` in metres, at most 1,120 m per side. The terrain is the
Environment Agency's 2022 composite 1 m bare-earth model, read in byte ranges from the
cloud-optimized copy that Rebalance Earth hosts on Source Cooperative. One request is
limited to 128 requests, 16 MiB downloaded, 16 MiB decoded and 15 seconds. An area over 1,000 m
on one side is read from the 2 m overview in the same files, which holds bilinear averages of
the 1 m samples; the issue `england-terrain-2m` and the source's `operation` say so. A tile
without that overview counts as a gap, it is not read at 1 m instead. Samples the survey does not have stay
missing and are listed as a gap. Show the credits of the layer.

`loadEnglandSurface({ bounds, signal, fetch })` reads the matching first-return surface model,
with buildings and trees, surveyed from 11 November 2016 to 5 May 2022. It has the same bounds,
limits, host and licence, and is read at 1 m for every area. Pass the result as `surface` to
`contextSnapshotFromFootprintIntermediate(…, { mode: 'estimated', sampleGroundElevation, surface })`
with ground heights in ODN: outlines without a height in their source then get the median of the
surface at least 1 m inside them, less the ground. `height_provenance` is
`measured-surface-model`, neither stated nor estimated. Stated heights stay. Outlines with fewer
than four samples or less than a tenth of their area surveyed, or a result below 2.5 m or above 350 m, are estimated as without a surface and
name the reason in `height_not_measured`. The issue `building-heights-measured` counts both.
The function rejects when no sample could be read, so load the buildings without `surface` then.
The surface is a further source of the snapshot with its own rights; the outlines keep theirs,
so a measured height does not make them exportable.

After building the package, `node packages/site-context/scripts/live-smoke-england-heights.mjs`
compares real buildings at three places in London with and without the surface.

## Vienna municipal context

The catalogue lists the city's LoD2.1 buildings and terrain model. The package has no reader for them yet. The city's downloads send no CORS header, so a browser needs a relay for them.

`readViennaTrees({ bounds, signal, fetch })` reads the municipal [tree inventory](https://www.data.gv.at/katalog/dataset/c91a4635-8b7d-43fe-9b27-d95dec8392a7) for a WGS84 rectangle of at most 0.014° by 0.009°. That service answers browsers directly. A query is limited to 1,500 records, 4 MiB and ten seconds. When the city does not return every tree, the reader also asks for the inner half of the area, and reports the gap. Each point keeps its municipal ID, position and, if given, species. The points carry no elevation.

## Shared OSM streetscape fallback

Use `readOsmStreetscape({ bounds, layers, signal })` only for the requested
classes that municipal or national sources leave uncovered. The bounds are
WGS84 degrees in west, south, east, north order, limited to a 500 m AOI on
each side.

The adapter reads a versioned [OpenFreeMap](https://openfreemap.org/)
OpenMapTiles release directly over CORS and returns clipped WGS84 geometry.
It accepts up to four z14 tiles, 2 MiB per decoded tile and 4 MiB across tiles
within one 15-second deadline. A worker reuses up to 8 MiB of immutable
versioned tiles in memory, with normal HTTP cache freshness. Each result
preserves the release, tile URLs, attribution and fragment identities.
Display the three credits of `streetscapeCredits('osm', bounds)` with their links:
OpenFreeMap, [© OpenMapTiles](https://openmaptiles.org/) and
Data © OpenStreetMap contributors with the [ODbL notice](https://www.openstreetmap.org/copyright).
Persistent export requires an ODbL distribution workflow.

Transportation supplies centre lines and source bridge segments. Water
and vegetation may include polygons, with source holes preserved when
clipping to an AOI. Tile geometry is generalized. Individual tree points
are returned only when supplied. Unknown classes are explicit coverage gaps.
There are no elevations or shadow occluders. A bridge or tunnel class may
declare relative grade. Ordinary OSM roads retain unknown grade. Use an
independent source for terrain placement or individual tree dimensions.

Run `node packages/site-context/scripts/osm-streetscape-smoke.mjs` after
building the package. On December 16, 2026, release `20261214_190122_pt`
returned the counts below, and warm reads used no network requests. A separate
browser CORS fetch loaded the TileJSON manifest and the decoded Paris tile. No
integrated viewer rendering was required for the transport check.

| AOI | Roads / water / bridges / vegetation |
| --- | ---: |
| Amsterdam | 59 / 6 / 1 / 12 |
| Paris | 164 / 2 / 4 / 44 |
| London | 39 / 1 / 9 / 1 |
| Berlin | 58 / 2 / 0 / 11 |
| Vienna | 92 / 3 / 3 / 28 |
| Helsinki | 86 / 33 / 0 / 5 |

None of these samples supplied individual tree points.

## Street plan services and credits

`streetscapeCredits(provider, bounds)` returns the credits, with links, of the
services a street-plan query over `bounds` contacts. Show them before loading and
beside the result. The Paris tree inventory is asked for, and credited, only in and
right beside Paris.

`nearCountry('NL' | 'FR', lon, lat)` tells whether a site lies in the Netherlands or
mainland France, or within a few kilometres of the border. Ask it before a national
service: the catalogue boxes also hold the neighbours. The outlines are generalized
from Kadaster Bestuurlijke Gebieden (CC BY 4.0) and IGN Admin Express COG (Licence
Ouverte 2.0) and are no reference for the border itself.
