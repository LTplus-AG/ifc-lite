<!-- This Source Code Form is subject to the terms of the Mozilla Public
     License, v. 2.0. If a copy of the MPL was not distributed with this
     file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

# Worldwide Site Context Architecture

Architecture and operational contract for loading, projecting, streaming, and
analyzing geographic site context around IFC models at any location on Earth,
with regional datasets upgrading a worldwide baseline.

## 1. Product Contract and Quality Dimensions

"Worldwide" means the coordinate, discovery, admission, and resource-management
architecture operates globally—not that every building, bare-earth DTM,
cadastral boundary, or survey-grade datum exists everywhere. Every context
result reports seven orthogonal quality dimensions rather than a single quality
flag:

| Dimension | Required distinctions |
| --- | --- |
| **Geometry** | planar footprint, estimated massing, source-height extrusion, semantic LoD surfaces, textured mesh |
| **Elevation** | DTM, DSM (includes roofs/vegetation), coarse relief, bathymetry, or unknown; pixel-centre spacing and no-data mask |
| **Position** | horizontal CRS/operation, vertical datum/operation, epoch, units, conversion accuracy, and persisted preview assumptions |
| **Semantics** | stable source key `(provider, dataset, sourceObjectId)`, attributes, surface classes, `BuildingPart` hierarchy |
| **Coverage** | queried region vs received footprint, achieved resolution, and reason-coded gaps (empty vs unqueried vs failed) |
| **Rights** | display, processing, analysis, caching, offline packaging, derivative export, and redistribution tracked separately |
| **Time** | acquisition interval, source release, catalog revision, and session pin (never silently rewritten mid-session) |

Loading is always user-initiated; opening an IFC never transmits site
coordinates without an explicit context action. Context is read-only unless
deliberately exported under allowed rights. Generated extrusions are never
labeled as measured CityGML roofs, and missing elevation or ocean coverage is
never fabricated as zero.

## 2. System Architecture and Package Ownership

The platform uses a **hybrid catalog + adapters** design: a declarative
versioned catalog selects datasets, reviewed adapters read direct
browser-compatible sources or optional prepared services, shared Rust domain
crates normalize geometry and terrain, and a single canonical loader
(`useIfcLoader.loadFile`) admits bounded models into the existing WebGPU
renderer.

```mermaid
flowchart TD
  Site["Site / corridor / local file"] --> Admit["Canonical load admission"]
  Catalog["Versioned dataset catalog"] --> Plan["Coverage and quality planner"]
  Admit --> Plan
  Plan --> Direct["Direct adapters (3D Tiles, COG, CityJSON/GML)"]
  Plan --> Prep["Optional server relay / preparation"]
  Direct --> Rust["Shared Rust domain (city-model, context)"]
  Prep --> Rust
  Rust --> Session["Bounded snapshot or stream session"]
  Session --> Ledger["ContextBudgetLedger & scene residency"]
  Ledger --> Renderer["Existing WebGPU renderer"]
  Session --> Freeze["Rights-gated frozen offline package"]
```

Finite context meshes share the WebGPU scene through `ContextBudgetLedger`.
Context sublimits are hard admission caps that yield to authored BIM models.
The optional 3D World toggle uses the existing Cesium overlay. Without a user's own
Cesium ion token it streams terrain and satellite images from Mapterhorn by level of
detail (`open-terrain.ts`, `open-ground.ts`), draws OpenFreeMap streets where no sharp
images are published, and builds one mesh from the same Overture buildings as the Site
panel (`open-buildings.ts`). It then makes no request to Cesium ion.

| Package / Crate | Ownership |
| --- | --- |
| `rust/city-model` | CityJSON/CityGML decoding, 3D face triangulation, height-grid meshing, and same-lattice terrain seam stitching (`height_grid_seam.rs`) |
| `rust/context` | Footprint WKB decoding, prism massing & glTF 2.0 `.glb` encoding (`massing.rs`), corridor planning (`corridor.rs`), analytical cut-and-fill earthworks (`earthworks.rs`), solar/shadow ray occlusion (`solar_shadow.rs`), and `IFCG` v1 binary vertical shift grids (`geoid.rs`) |
| `packages/geo` | Executable browser/Node CRS operation contract (`resolveTransformOperation`), compound WKT/EPSG normalization, `IFCG` v1 shift-grid decoder (`vertical-grid.ts`), and PROJ-verified controls |
| `packages/tiles3d` | Bounded 3D Tiles 1.0/1.1 traversal (explicit + implicit `QUADTREE`/`OCTREE` `.subtree`), `ADD`/`REPLACE` refinement, and `TilesetCameraSession` |
| `packages/site-context` | Declarative `WORLDWIDE_CONTEXT_CATALOG`, coverage planner, elevation/footprint/regional adapters (3DBAG, IGN, Berlin, Helsinki, PLATEAU, Copernicus), solar shadow analysis, control-point certification, and frozen offline package replay |
| `packages/geodata-ch` | Shared `openCog` HTTP range bridge plus Swiss LV95/LN02 discovery and services |
| `packages/drawing-2d` | Context-aware 2D architectural site sections (`site-section.ts`) for existing/graded terrain, neighbor cuts/silhouettes, and parcel markers |
| `packages/renderer` | Shared `ContextBudgetLedger` admission/eviction accounting without provider-specific logic |
| `apps/server` | Opt-in pinned elevation catalog relay, bounded GeoParquet footprint preparation service, staged catalog ops, per-tenant quotas, and redacted Prometheus metrics (`apps/server/src/context/mod.rs`) |
| `apps/viewer` & `packages/cli` | Canonical load orchestration (`WorldwideContextSection`, `ContextBudgetSession`, look-dev presets, `GeodeticTrustBadge`) and headless CLI workflows (`--import-footprints`, `--plan-corridor`, `--earthworks`, `--solar-shadow`, `--certify-controls`) |

## 3. Coordinate Operations and Vertical Policy

`@ifc-lite/geo` is the executable browser/Node transformation backend. Every
cross-frame operation resolves through `resolveTransformOperation`, which
normalizes axis order and linear units, enforces declared area-of-use bounds,
and records immutable operation provenance:

- **Independent PROJ controls:** Expected coordinates in
  `packages/geo/src/__fixtures__/operation-controls.json`
  and
  `packages/geo/src/__fixtures__/backend-controls.json`
  are generated offline with native PROJ `cs2cs --only-best=yes` (covering Swiss
  LV95, German ETRS89 UTM32, Dutch RD New / EPSG:7415, US NAD83 survey feet,
  southern UTM 56S, Arctic EPSG:3413, and dateline UTM 60N/1N). Missing required
  datum grids refuse with `required-grid-unavailable`; unsupported epochs refuse
  with `unsupported-epoch`.
- **Conversion accuracy:** Same-CRS normalization has `0 m` mathematical error.
  Cross-CRS conversion accuracy is `null` (unestablished) unless proven; strict
  resolution refuses it, while `accuracyPolicy: 'allow-unestablished'` permits
  explicitly marked non-analysis use (`trustedForAnalysis: false`). Native PROJ
  preparation remains the optional boundary for operations requiring unbundled
  grids or epochs.
- **Strict vertical policy:** Unknown heights (`vertical-unknown`), mismatched
  datums (`vertical-mismatch`), and mismatched units (`vertical-unit-mismatch`)
  refuse by default:
  1. *Same known datum:* admitted directly.
  2. *Verified shift grid:* `resolveTransformOperation` supports forward and
     reverse vertical datum conversion via a SHA-256-pinned binary `IFCG` v1
     grid (`packages/geo/src/vertical-grid.ts`, wire-compatible with
     `rust/context/src/geoid.rs`), refusing tamper, malformed digests,
     out-of-bounds queries, and nodata cells.
  3. *Context preview:* `verticalPolicy: 'context-preview-unconverted'` retains
     original Z, records `verticalStatus: 'assumed-unconverted'`, marks
     `trustedForAnalysis: false`, and persists the original
     `outputHeightReference`.
- **Precision & certification:** World coordinates stay in `f64`; a local RTC
  origin is subtracted before `f32` GPU upload. `certifySiteControlPoints`
  evaluates independent XY/Z survey control points and emits deterministic
  SHA-256 placement receipts surfaced by `GeodeticTrustBadge`
  (`survey-verified`, `grid-converted`, `declared-frame`, `contextual-assumed`).

## 4. Data Sources, Adapters, and Analysis Capabilities

Datasets are declared in `WORLDWIDE_CONTEXT_CATALOG` with zero country
conditionals in viewer or renderer code:

| Layer / Capability | Implementation & Qualification Boundary |
| --- | --- |
| **Elevation (Copernicus GLO-30)** | Shared `openCog` range reader with strong-ETag `If-Match` validation, exact `206 Content-Range` verification, `PixelIsArea`/`PixelIsPoint` overview centres, and GDAL parity in `packages/site-context/src/providers/__fixtures__/elevation-control.json`. The viewer reads Mapterhorn tiles directly and falls back to GLO-30 on Microsoft Planetary Computer; an opt-in server relay (`/api/context/elevation`) serves the pinned S3 objects, which have CORS restrictions. Classified strictly as DSM (`EPSG:3855` EGM2008). Same-lattice border stitching (`height_grid_seam.rs`) bridges only matching CRS/datum/spacing non-nodata borders; `splitDateline` partitions antimeridian queries under one cumulative budget. |
| **Coarse / Ocean Relief** | GEBCO and NOAA ETOPO remain unadmitted by default due to missing strong HTTP ETags and heterogeneous vertical datums; ocean gaps are reported explicitly rather than filled with zero. |
| **Global Footprints (Overture GeoParquet)** | The viewer reads the public release directly. Opt-in server preparation (`/api/context/footprints`) instead reads finite operator-configured manifests under strict shard/byte/row/time caps into an immutable, crash-safe local cache. Preserves source WKB, credits, and nullable height attributes. Visualization-plane footprints keep unknown artifact export permissions until ODbL obligations are reviewed; optional prism extrusion (`massing.rs`) distinguishes `source-attribute-relative` from `estimated-massing`. On the England terrain, `measured-heights.ts` first measures missing heights on the Environment Agency's first-return surface model (`measured-surface-model`); the outlines keep their own source and rights. |
| **Regional Buildings** | **Switzerland (`geodata-ch`)** LV95/LN02 services; **Netherlands (3DBAG)** CC BY 4.0 `EPSG:7415` single-building and bounded-area CityJSONFeature API (3D Tiles `EXT_meshopt_compression` remains unadmitted); **France (IGN BD TOPO)** Lambert-93/IGN69 footprints with gutter heights; **Berlin** LoD2 CityGML `EPSG:25833`/DHHN2016; **Japan (PLATEAU)** MLIT `EPSG:6677` CC BY 4.0 adapter; **Germany (`basemap.de`)** runtime-only service terms forbid persistent storage, so snapshot preparation refuses prior to network access. |
| **Regional Terrain** | **Switzerland** swissALTI3D; **Netherlands** AHN4 via PDOK's WCS (NAP); **France** IGN RGE ALTI (IGN69); **Berlin** DGM1 (DHHN2016); **Helsinki** 2021 elevation model (N2000); **England** Environment Agency LiDAR (ODN), 1 m, or 2 m for an area over 1,000 m per side; **Austria** BEV ALS DTM in byte ranges (EVRF2000 Austria, or converted with the BEV's Höhen-Grid to EPSG:5778 and Wiener Null). The viewer uses a regional source only where the model declares the same vertical datum, and otherwise the approximate worldwide source. The city of **Vienna**'s own model is a catalogue entry without a reader. |
| **Terrain Replacement Masks** | Shared Rust subtracts the union of actual received triangle footprints (not dataset bounding boxes) when a higher-quality terrain with matching datum/sampling is active; hiding or removing the regional model restores the baseline. |
| **3D Tiles 1.1 Streaming** | `TilesetCameraSession` supports bounded explicit camera-window replay through the CLI. It assigns stable local identities from a declared source property and keeps the previous resident set if it cannot adopt a complete replacement. The viewer loads finite context snapshots. |
| **Corridors, Earthworks & Solar** | `rust/context/src/corridor.rs` consumes LandXML/IFC alignments across southern and multi-frame UTM partitions (refusing polar and unsplit antimeridian boxes). `earthworks.rs` splits triangles along exact `dz = 0` contours for analytical cut/fill volumes and LandXML 1.2 export. `site-section.ts` cuts terrain, neighbor meshes, silhouettes, and parcel ticks into SVG layers. `solar_shadow.rs` + `solar-analysis.ts` compute AABB-accelerated direct sun hours and right-to-light neighbor impact. |

## 5. Bounded Sessions, Storage, and Server Operations

- **Canonical admission and identity:** Viewer context snapshots enter through
  `useIfcLoader.loadFile` and reserve capacity through `ContextBudgetSession`.
  Camera replays use a separate bounded identity map in `TilesetCameraSession`.
  Viewer entity lookup uses `toGlobalIdFromModels` and `resolveEntityRef`.
- **Frozen offline packages:** `packages/site-context/src/frozen*.ts`
  materializes explicit finite region/quality snapshots independently of camera
  cache state, embedding source pins, releases, gap records, notices, and
  SHA-256 digests. Display-only sources cannot enter offline packages.
- **Server operations:** See the [Server Guide](../guide/server.md) for opt-in
  environment variables and CLI usage. `apps/server/src/context/ops.rs`
  provides:
  - Atomic immutable catalog lifecycle (`context-catalog-ops stage|promote|revoke|rollback`)
    where revoked digests are persisted and can never be restored by rollback.
  - Bounded hashed-key per-tenant sliding-window quotas (`TenantQuota`, capped
    at 4,096 buckets with expired-entry + LRU eviction so bogus-key floods
    cannot lock out legitimate tenants).
  - RAII `InflightGuard` gauges preventing leaked in-flight counts on client
    disconnect or cancellation.
  - Redacted Prometheus metrics on `GET /api/v1/metrics` (`ifc_context_*`) with
    zero PII, coordinates, model names, or credentials.

## 6. Open Qualification Gates

This architecture and its automated tests (including the fixture corpus in
`packages/site-context/test/fixtures/context-corpus.json`)
prove component contracts and bounded pilots, not a worldwide production
release. Three external gates remain before public default rollout:

1. **Engineering placement witnesses:** Permissioned authoring-tool IFC +
   context pairs with independent XY/Z survey controls across target regions and
   datums.
2. **Rights & licence sign-off:** Artifact-specific ODbL classification before
   public serving or export of prepared Overture footprints, plus any
   runtime-only policy resolution for restricted regional services.
3. **Production hosting & device budgets:** Operator-owned relay/preparation
   hosting, accepted SLO and egress ceilings, and multi-device hardware
   benchmarks across desktop, integrated GPU, and mobile profiles.

See also the [Site Context Guide](../guide/site-context.md) for user-facing
usage and the [Server Guide](../guide/server.md) for deployment configuration.
