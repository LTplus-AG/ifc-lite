# Exporting Data

Guide to exporting IFC data in various formats.

## Textured IFC in the web viewer

Normal IFC exports, visible subsets, and Export modified IFC… package retained image
resources into `.ifczip` automatically. The archive preserves original PNG/JPEG
bytes, the IFC entry directory, and relative texture paths; authored images use
content-addressed filenames. Untextured models continue to download as `.ifc`.
SDK IFC exports and Export modified IFC… omit unreachable appearance resources
created by tracked commands, while the original session keeps those rows and
images for Undo/Redo. Imported resources are preserved; this is not general
cleanup of orphan entities from another authoring session.
The serialization helper prepares an uncommitted atomic view and preserves the
live allocator watermark. It still copies overlay/history arrays temporarily;
compact output does not imply lower peak memory. Reopened formerly active image
rows become imported source and remain outside authored-only cleanup.
Export is unavailable while images load and refuses missing or budget-omitted resources
rather than producing an apparently complete textureless file.

Merged textured-model export currently requires texture URL remapping and is
unavailable. Export each model separately to preserve its appearance. Subset
archives may retain unused images from their source model. The STEP subset
closure retains inverse texture maps for included faces, including maps created
or retargeted through pending edits.

## Upload to Cesium ion

Choose **File → Cesium ion** (also available in the command palette and mobile
export menu), select a STEP IFC model, and provide a Cesium ion token with
`assets:write` permission. The viewer uploads that model's complete IFC with
pending property, attribute, geometry, georeferencing, and schedule edits applied.
Hidden elements remain included. Uploads go directly from your browser to Cesium
ion and its temporary S3 storage; no IFClite server receives the model or token.

The token stays in memory and is cleared when the dialog closes, unless you
choose to keep it (see below). It is never sent to analytics.

IFC4 and IFC4X3 uploads use the canonical compatibility exporter after applying
edits. It normalizes map units to metres. When the physical scale is one, supported
map rotation and translation move into the original root `IfcLocalPlacement`
frames; child placements, representations, openings and fills retain their
original relationships. Cesium ion evaluates `IfcLinearPlacement` without a
transformed `PlacementRelTo`, so each linear placement is written as the
equivalent `IfcLocalPlacement` (same parent, its resolved curve frame); a linear
placement without `PlacementRelTo` is refused. Other supported uniform scales (for
example the UTM 0.9996) give every product a fresh root placement and wrap its
representations in a uniformly scaled mapped representation, under stricter
ownership checks. Linear placements are resolved for that root and then
bypassed, with or without `PlacementRelTo`; one whose `IfcAxis2PlacementLinear`
sets `Axis` or `RefDirection` is refused. Besides Body geometry, curve-only
representations such as an alignment's `Axis` or a `FootPrint` are carried
through scaled; other non-Body representations are refused. Alignment layout
parameters (segment lengths and start points) are not rewritten, so tools that
rebuild an alignment from them rather than from its `Axis` curve are off by the
map scale factor (0.04% at 0.9996). Type geometry that no occurrence
instantiates gets the same scale at type level. An instance placed in the
exported file, with an identity mapping target or one written in the exported
coordinates, lands on the authored map coordinates; a target copied with a
translation from the original file is off by that translation times one minus
the scale. A type map nested inside another such map, or too deeply nested to
leave room for the type-level wrapper and an instance, is refused.
These transformations preserve
physical map coordinates, project units, properties and authored shape data.
Ordinary IFC downloads retain their original coordinate representation.
Cesium ion applies a geoid only for vertical CRS codes it recognises, such as
`EPSG:3855` (EGM2008 height), and treats other heights as ellipsoidal. A
recognized `VerticalDatum` name (`EVRS2007` or `EGM2008`, including an
optional `height` suffix and parenthesized `WGS84`/`WGS 1984`) is uploaded as
`EPSG:3855`, which places sea-level heights on Cesium terrain to within the
named datum's offset from EGM2008 (typically decimetres). Explicit EPSG codes
and ellipsoidal datum names are uploaded as authored. Unrecognized names,
including local project-zero datums, are preserved; this compatibility option
does not infer a geoid height from arbitrary free text.
Cesium ion currently tiles `IfcSectionedSolidHorizontal` sweeps (for example
girders and pavement along an alignment) without their full alignment
geometry, with or without this compatibility export. IFC2X3
uploads keep their source schema and edits without an implicit upgrade.

Unsupported coordinate consumers, ambiguous units or export warnings stop the
upload before network transfer, and the dialog lists each reason. For a model without georeferencing, set its
location in Cesium ion. No undocumented heading or placement override is sent.
A successful upload starts tiling; follow the asset link to check its progress.

**Cancel upload** stops pending network work. An asset already created remains
in your account, including when upload or completion fails. Follow its link to
inspect or remove it before retrying. The viewer does not automatically delete
assets. IFCX, LandXML, and models with retained image resources are currently
unsupported by direct upload; textured models should be exported as IFCZIP to
retain their images.

The integration follows the [Cesium ion upload API](https://cesium.com/learn/ion/ion-upload-rest/)
and adapts the MPL-2.0 upload feature from
[GeoBIM's published IFClite fork](https://github.com/christof2304/ifc-lite/releases/tag/geobim-2026-09-24).

Cesium uploads can be cancelled from their dialog or the status-bar Activity
tray. The tray records **Cancelled** after native work drains; any already
created remote asset remains available for inspection. A later retry has its
own cancellation authority. Deviation CSV exports also appear in Activity and
can be cancelled before the file is downloaded. Writers without a native abort
contract offer no Activity Cancel action.

### Placement acceptance evidence

The catalogued `tests/models/buildingsmart/Infra-Bridge.ifc` is a real SketchUp
2024 IFC4 model with millimetre project and map units. Canonical map-unit
normalization preserves its engineering geometry and physical map coordinates.
An actual viewer upload retained an edited girder `Name`; the complete tiled
output preserved all 48 product `GlobalId` values, the other Names, and the
normalized control's geometry and tile transforms.

The catalogued `tests/models/ifc5/Georeferencing_georeferenced-bridge-deck.ifc`
is an IfcOpenShell-authored IFC4X3_ADD2 model with map rotation and scale. An
actual production SDK compatibility export and a combined viewer upload retained
an edited slab `Name` and `GlobalId`; their stored tiled geometry matches the
independently checked mapped control. The visually verified native Cesium control
places the deck north–south along Golden Gate Bridge without a display correction.
The combined upload also completed native Cesium rendering with identical geometry
and tile transforms; its screenshot capture was unavailable. These are bounded
fixture checks, not a claim that every IFC coordinate layout or authored CRS is
supported. Datum
accuracy depends on the authored CRS and the tiler's transformation.

The [acceptance evidence](https://github.com/LTplus-AG/ifc-lite/blob/9fdc6b889/docs/architecture/evidence/cesium-ion-6587/README.md)
retains original failed controls, corrected compatibility exports, independent
geometry checks, actual metadata and screenshots. Mounted regressions exercise
the selected model, pending edits, IFC2X3 schema retention, and refusal before
transport. Earlier unchanged-source failures are historical controls; they do
not establish a general provider defect.

### Keep a token for the 3D World

The 3D World needs no token. If you have a Cesium ion account and prefer its
terrain, imagery, OSM Buildings or photorealistic tiles, tick **Keep this token
in this browser** below the token field. **Site → Base map → Use your own Cesium
ion token** opens the same dialog. The token is then saved in this browser's
storage, the 3D World uses your account's sources, and **Photorealistic** appears
among the base maps. Clear the tick to remove the token.

A read-only token is enough for the 3D World and safer to keep than one with
`assets:write`.

## Quick Start: CDN Export (No Build Required)

Export IFC to GLB directly in the browser with zero setup:

```html
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>IFC to GLB Export</title>
</head>
<body>
    <input type="file" id="file" accept=".ifc">
    <div id="status"></div>

    <script type="module">
        import { GeometryProcessor } from "https://cdn.jsdelivr.net/npm/@ifc-lite/geometry/+esm";
        import { selectModelMeshes } from "https://cdn.jsdelivr.net/npm/@ifc-lite/geometry/geometry-class/+esm";
        import { renderFrameWorldMatrix } from "https://cdn.jsdelivr.net/npm/@ifc-lite/geometry/world-frame/+esm";
        import initWasm from "https://cdn.jsdelivr.net/npm/@ifc-lite/wasm/+esm";

        // Initialize WASM with explicit path for CDN
        const wasmUrl = "https://cdn.jsdelivr.net/npm/@ifc-lite/wasm/pkg/ifc-lite_bg.wasm";
        await initWasm({ module_or_path: wasmUrl });

        document.getElementById("file").addEventListener("change", async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const processor = new GeometryProcessor();
            try {
                await processor.init();

                const buffer = new Uint8Array(await file.arrayBuffer());
                const result = await processor.process(buffer);

                // Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
                const notBuilt = ["IfcSpace", "IfcSpatialZone", "IfcOpeningElement", "IfcOpeningStandardCase", "IfcVirtualElement"];
                const model = selectModelMeshes(result.meshes) // without type geometry
                  .filter((m) => !notBuilt.includes(m.ifcType ?? ""));

                // GLB is assembled in Rust (ifc-lite-export) over the meshes the
                // processor already produced — no re-meshing. Load the lazy extras
                // WASM module once before calling Rust exporters in the browser.
                await processor.ensureExtras();
                // Meshes of a model far from zero arrive moved close to it. The matrix puts the GLB back in its place.
                const toWorld = renderFrameWorldMatrix(result.coordinateInfo);
                // The three switches: metadata, lit materials, self-illumination.
                const glb = processor.exportGlbFromMeshes(model, false, true, false, toWorld);

                // Download the GLB file
                const blob = new Blob([glb], { type: "model/gltf-binary" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = file.name.replace(/\.ifc$/i, ".glb");
                a.click();
                URL.revokeObjectURL(url);

                document.getElementById("status").textContent = "Done!";
            } catch (error) {
                document.getElementById("status").textContent = "Error: " + error.message;
            } finally {
                processor.dispose();
            }
        });
    </script>
</body>
</html>
```

!!! note "HTTP Server Required"
    This file must be served from an HTTP server (not `file://`). Use `npx serve .` or `python -m http.server 8000`.

## Overview

IFClite supports multiple export formats, as well as GLB import for loading existing 3D assets:

```mermaid
flowchart LR
    subgraph Input["Input"]
        IFC["ParseResult"]
        GLBIn["GLB Import"]
    end

    subgraph Formats["Export Formats"]
        glTF["glTF/GLB"]
        IFCOut["IFC (roundtrip)"]
        Parquet["Apache Parquet"]
        JSON["JSON-LD"]
        CSV["CSV"]
        LandXML["LandXML (terrain)"]
        CityJSON["CityJSON 2.0"]
    end

    subgraph Uses["Use Cases"]
        Viewer["3D Viewers"]
        Roundtrip["IFC Roundtrip"]
        Analytics["Data Analytics"]
        Linked["Linked Data"]
        Spreadsheet["Spreadsheets"]
        Civil["Civil / Survey Tools"]
        GIS["City Models / GIS"]
    end

    GLBIn --> Viewer
    IFC --> glTF --> Viewer
    IFC --> IFCOut --> Roundtrip
    IFC --> Parquet --> Analytics
    IFC --> JSON --> Linked
    IFC --> CSV --> Spreadsheet
    IFC --> LandXML --> Civil
    IFC --> CityJSON --> GIS
```

## glTF / GLB Export

GLB is assembled in Rust (`ifc-lite-export`) and reached through `GeometryProcessor`
in `@ifc-lite/geometry`. (The old `GLTFExporter` class was retired.)

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';
import { selectModelMeshes } from '@ifc-lite/geometry/geometry-class';
import { renderFrameWorldMatrix } from '@ifc-lite/geometry/world-frame';

const gp = new GeometryProcessor();
await gp.init();
await gp.ensureExtras();

// From IFC bytes (meshes internally):
const glb = gp.exportGlb(
  bytes,                 // Uint8Array of the .ifc
  true,                  // includeMetadata: expressId/ifcType/GlobalId in node extras
  new Uint32Array(),     // hidden  express-ids (empty = none hidden)
  undefined,             // isolated: undefined = no filter; a Uint32Array = keep ONLY these (empty = keep nothing)
  // hidden IFC types: not built parts that can cover walls and doors ('' = none hidden)
  'IfcSpace,IfcSpatialZone,IfcOpeningElement,IfcOpeningStandardCase,IfcVirtualElement',
  true,                  // lit: PBR materials; false = flat KHR_materials_unlit
);
await saveFile('model.glb', glb);

// Or, if you already meshed the model, skip the re-mesh:
const result = await gp.process(bytes);
// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
const model = selectModelMeshes(result.meshes) // without type geometry
  .filter((m) => !notBuilt.includes(m.ifcType ?? ''));
const glb2 = gp.exportGlbFromMeshes(
  model,
  /* includeMetadata */ true,
  /* lit */ true,
  /* emissive */ false,
  // The frame the meshes sit in, so a georeferenced model lands at its world position.
  renderFrameWorldMatrix(result.coordinateInfo),
);
```

`exportGlb` always emits a single binary **GLB** (`model/gltf-binary`). Per-element
RTC origins ride a glTF node translation so large-coordinate models stay precise.
For both IFC bytes and loaded meshes, the exporter carries available metallic and
roughness values into the glTF material. Meshes without these values use metallic
`0` and roughness `1`.

### glTF Options

| Parameter | Meaning |
|-----------|---------|
| `includeMetadata` | Write `expressId` / `ifcType` / `GlobalId` (plus `modelId` for federated exports) into each node's `extras` |
| `hidden` | Express-ids to omit (mirrors the viewer's hide set) |
| `isolated` | `undefined` = no isolation filter (everything not hidden exports). A `Uint32Array` = an **active** allowlist: only these express-ids export, and an **empty** array exports nothing (`NO_RENDER_GEOMETRY`). Pass `undefined`, not `new Uint32Array()`, when your filter is inactive — `exportObj` follows the same contract (`isolated?`); on the Rust side this is `GltfOptions::isolated` / `ObjOptions::isolated: Option<Vec<u32>>` (`None` vs `Some(ids)`) |
| hidden-types CSV | IFC class names to drop wholesale, e.g. `IfcSpace,IfcOpeningElement` |
| `lit` | `true` (default) emits standard PBR materials that shade from normals; `false` emits flat `KHR_materials_unlit` materials |
| `emissive` | `true` sets each material's `emissiveFactor` to its base colour, for renderers with no ambient light; default `false` |
| `nameByGlobalId` | `true` makes each element one node under the scene, named by its `GlobalId`, with its mesh parts as children; default `false` (one unnamed root over every part). See below |

### glTF with Metadata

```typescript
const glb = gp.exportGlb(bytes, /* includeMetadata */ true, new Uint32Array(), undefined, '');

// With includeMetadata, each mesh node carries identifying extras:
// {
//   "nodes": [{
//     "mesh": 0,
//     "extras": {
//       "expressId": 123,
//       "ifcType": "IfcWall",
//       "GlobalId": "2O2Fr$t4X7Zf8NOew3FL9r"
//     }
//   }]
// }
```

Property sets are not embedded in the GLB; export them separately (CSV, JSON-LD,
Parquet) and join on `expressId` / `GlobalId` when you need both.

### Element nodes named by GlobalId

By default every mesh node hangs under one unnamed root, and an element with
several parts (a window's frame and glass, a layered wall) is several unrelated
sibling nodes. Tools that identify objects by node name need one named node per
element instead. Pass `nameByGlobalId` (CLI: `--name-by-global-id`):

```typescript
const glb = gp.exportGlb(
  bytes, false, new Uint32Array(), undefined, '',
  /* lit */ true, /* emissive */ false, /* nameByGlobalId */ true,
);
// {
//   "scenes": [{ "nodes": [2, 3] }],
//   "nodes": [
//     { "mesh": 0 }, { "mesh": 1 },
//     { "name": "2O2Fr$t4X7Zf8NOew3FL9r", "children": [0, 1], "translation": [...] },
//     ...
//   ]
// }
```

Each element node sits directly under the scene and carries a copy of the root
translation and site rotation, so every part lands exactly where it does
without the option; geometry, accessors and materials are unchanged. An element
without a usable `GlobalId` keeps its own node, unnamed. glTF does not require
unique names, so a file that gives two elements the same `GlobalId` exports two
nodes with that name. Mesh-node `extras` work
as before when `includeMetadata` is on. In Rust the option is
`GltfOptions::with_name_by_global_id(true)`, and on the raw wasm API it is the
sibling method `exportGlbNamedByGlobalId`, which takes `exportGlb`'s parameters.
It applies to the in-memory
GLB, the bounded large-model GLB and the multi-buffer `.gltf` alike.
`exportGlbFromMeshes` does not take it: the viewer's meshes carry no `GlobalId`.

## Parquet Export

Export to Apache Parquet for analytics with tools like DuckDB, Pandas, or Polars:

```typescript
import { ParquetExporter } from '@ifc-lite/export';

// The exporter needs the parsed data store. Pass a GeometryResult too if
// you also want the vertex/index/mesh tables:
const exporter = new ParquetExporter(store, geometryResult);

// Export the whole model as a single .bos archive (a ZIP of Parquet files:
// Entities, Properties, Quantities, Relationships, Strings, a Metadata.json,
// SpatialHierarchy when available, plus the VertexBuffer/IndexBuffer/Meshes
// tables when a GeometryResult was supplied; pass { includeGeometry: false }
// to skip them):
const bos = await exporter.exportBOS();
await saveFile('model.bos', bos);

// Or export one table at a time. Valid names: 'entities' | 'properties' |
// 'quantities' | 'relationships' | 'strings' | 'vertices' | 'indices' | 'meshes'.
const entitiesParquet = await exporter.exportTable('entities');
await saveFile('entities.parquet', entitiesParquet);

const propsParquet = await exporter.exportTable('properties');
await saveFile('properties.parquet', propsParquet);

const quantsParquet = await exporter.exportTable('quantities');
await saveFile('quantities.parquet', quantsParquet);
```

Pass a `MutablePropertyView` as the third constructor argument to export live
entity, relationship, property, and quantity rows, including sets on created
entities. `exportBOS` copies the view when it is called, so edits you make while
it runs are in none of its tables. Geometry rows still come from the supplied geometry result; use STEP
or IFC5 export when geometry payload edits must be included.

For large integer literals in `IfcNumericMeasure` properties, use `ValueString`
for the exact digits and `ValueReal` for the nearest finite double. If the
number overflows a double, `ValueReal` is null. Bounded properties also have a
null `ValueReal`, even when a single bound looks like a number.

When copying parsed properties into a `PropertyTableBuilder`, pass
`structure: prop.structure` and `dataType: prop.dataType` to `add`. The table
needs the structure to distinguish a single bound from a scalar with the same
digits. If you call `groupPropertySetsByInstance` directly, pass the table's
`valueReal` array after `unitId` to restore the bounded marker.

### Parquet Schema

Column names are PascalCase (ara3d BIM Open Schema style); entity types are
PascalCase class names such as `IfcWall`:

```mermaid
erDiagram
    ENTITIES {
        int64 ExpressId PK
        string GlobalId
        string Name
        string Description
        string Type
        string ObjectType
        boolean HasGeometry
        boolean IsType
    }

    PROPERTIES {
        int64 EntityId FK
        string PsetName
        string PropName
        string PropType
        string ValueString
        float64 ValueReal
        int64 ValueInt
        boolean ValueBool
    }

    QUANTITIES {
        int64 EntityId FK
        string QsetName
        string QuantityName
        string QuantityType
        float64 Value
        string Unit
        float64 UnitSiScale
        string Formula
    }

    RELATIONSHIPS {
        int64 SourceId FK
        int64 TargetId FK
        string RelType
        int64 RelId
    }

    ENTITIES ||--o{ PROPERTIES : has
    ENTITIES ||--o{ QUANTITIES : has
    ENTITIES ||--o{ RELATIONSHIPS : from
    ENTITIES ||--o{ RELATIONSHIPS : to
```

`Value` in `QUANTITIES` is the number the model states, in the quantity's own unit
or in that of the project. `Unit` names that unit, and `Value * UnitSiScale` is
the size in SI units (m, m², m³, kg, s). Use it before you add or compare rows:
two walls can have the length 3, one in metres and one in millimetres. Both columns
are null when the unit cannot be read. A count or a plain number has no `Unit`
and the scale 1. The Rust `.bos` writer does not write these two columns.

### Using Parquet with Python

```python
import polars as pl

# Load exported data
entities = pl.read_parquet('entities.parquet')
properties = pl.read_parquet('properties.parquet')
quantities = pl.read_parquet('quantities.parquet')

# Analyze wall areas
wall_areas = (
    entities
    .filter(pl.col('Type').str.contains('IfcWall'))
    .join(quantities, left_on='ExpressId', right_on='EntityId')
    .filter(pl.col('QuantityName') == 'NetSideArea')
    .with_columns((pl.col('Value') * pl.col('UnitSiScale')).alias('area_m2'))
    .group_by('Type')
    .agg([
        pl.count('ExpressId').alias('count'),
        pl.sum('area_m2').alias('total_area'),
        pl.mean('area_m2').alias('avg_area')
    ])
)
print(wall_areas)
```

### GeoParquet footprints (native export)

The Rust `.bos` writer (feature `parquet-bos`) adds two columns to
`Entities.parquet` when called as `export_bos_with_footprints` instead of
`export_bos`:

- `Footprint`: each element's outline seen from above, as a WKB
  MultiPolygon (2D, OGC-valid), one part or several. The `geo` metadata
  lists `MultiPolygon` as the only geometry type, so GDAL writes the
  column to GeoPackage without `-nlt PROMOTE_TO_MULTI`. Null for openings
  (they cut, not build), when the entity has no placed geometry (a type
  without occurrences included), or when its meshes are all unexportable
  (non-finite values, broken indices), have no plan area (a vertical
  surface without thickness) or project only to slivers under 0.5 mm.
  Elements with meshes but no footprint are counted in `Metadata.json`
  `footprints.warnings`.
- `FootprintBbox`: its `{xmin, ymin, xmax, ymax}` struct.

The table then carries GeoParquet 1.1 `geo` metadata, so GeoParquet readers
such as DuckDB and GeoPandas read `Footprint` as a geometry column. Coordinates are map
coordinates (easting, northing, in the CRS's map unit: metres for a metric
CRS) when the model has an `IfcMapConversion` to an `IfcProjectedCRS` that
states an EPSG code ([how it is read](#reading-the-epsg-code)),
else IFC world metres. The column's `geo.columns.Footprint.crs` is the CRS
as full PROJJSON, which GDAL, DuckDB spatial and GeoPandas read as that EPSG
code. The exporter has no CRS database, so it carries definitions only for the
UTM zones of WGS 84, ETRS89 and NAD83 and 15 further projected CRSs
(`scripts/generate-geoparquet-projjson.py`). The `crs` is `null` (unknown,
never omitted, since an omitted `crs` means WGS 84 lon/lat) when the model is
not georeferenced, when its CRS is compound or not in metres, or when the code
has no bundled definition; a warning then says which.

`Metadata.json` names the code under `footprints.crs` whenever one was
resolved, including those last three cases; for a model that is not
georeferenced it is `null`, since the coordinates are local IFC metres in no
CRS. Setting that code by hand is only correct when the coordinates are in the
CRS's own axis unit. For a compound CRS (use its horizontal part) or a code
without a bundled definition, that means the map unit is a metre: the export
then wrote metres, and there is no warning that the map unit is not a metre.
With a non-metre map unit (that warning is present) the coordinates are in
that map unit, so they match only a CRS whose axes use the same unit:

```sql
-- DuckDB, after unzipping model.bos, when the crs is null but
-- footprints.crs is EPSG:3035 and the map unit is a metre
LOAD spatial;
SELECT Type, ST_Area(Footprint) AS area,
       ST_SetCRS(Footprint, 'EPSG:3035') AS geom
FROM 'Entities.parquet' WHERE Footprint IS NOT NULL;
```

The column is a plain BYTE_ARRAY, not Parquet's native GEOMETRY logical type
(GeoParquet 2.0): pyarrow 17 to 19 cannot open a file that uses it.

From the CLI, `ifc-lite export model.ifc --format geoparquet --out footprints.parquet`
writes the same `Entities` table with these columns as a standalone GeoParquet file
(no `.bos` around it). The CRS, or the warning saying why there is none, is printed
on stderr instead of `Metadata.json`; `@ifc-lite/geometry`'s `exportGeoParquet`
returns it as `crs` and `warnings`. Unlike the `.bos`, which keeps null footprints,
the CLI refuses a model where no element produced a footprint and writes no file.

## JSON-LD Export

Export as linked data for semantic web applications:

JSON-LD is produced in Rust (`ifc-lite-export`) via `GeometryProcessor`:

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';

const gp = new GeometryProcessor();
await gp.init();
await gp.ensureExtras();

const jsonld = gp.exportJsonld(
  bytes,                 // Uint8Array of the .ifc
  '',                    // ontology context ('' ⇒ buildingSMART IFC4 ADD2 OWL)
  true,                  // includeProperties
  false,                 // includeQuantities
  true,                  // pretty
  undefined,             // express-id isolation filter — see below
);

await saveFile('model.jsonld', jsonld);
```

The isolation filter carries a null-vs-empty distinction, the same one
`exportObj` / `exportGlb` / `exportStep` use: `undefined` means "no filter",
and an empty `Uint32Array` means "the filter is active and matched nothing",
which produces an empty `@graph`. Collapsing the two would hand a user who
asked for a subset the entire model.

Each property node's `@type` preserves its IFC class: `IfcPropertySingleValue`,
`IfcPropertyEnumeratedValue`, `IfcPropertyListValue`, `IfcPropertyBoundedValue`,
`IfcPropertyTableValue`, `IfcPropertyReferenceValue`, or `IfcComplexProperty`.
Single values retain their JSON primitive; the other kinds retain their flat
text display in `ifc:nominalValue`.

### JSON-LD Structure

```json
{
  "@context": {
    "@vocab": "https://standards.buildingsmart.org/IFC/DEV/IFC4/ADD2/OWL#",
    "ifc": "https://standards.buildingsmart.org/IFC/DEV/IFC4/ADD2/OWL#"
  },
  "@graph": [
    {
      "@id": "ifc:123",
      "@type": "ifc:IfcWall",
      "ifc:expressId": 123,
      "ifc:globalId": "2O2Fr$t4X7Zf8NOew3FL9r",
      "ifc:name": "Wall-001",
      "ifc:hasPropertySets": [
        {
          "@type": "ifc:IfcPropertySet",
          "ifc:name": "Pset_WallCommon",
          "ifc:hasProperties": [
            {
              "@type": "ifc:IfcPropertySingleValue",
              "ifc:name": "IsExternal",
              "ifc:nominalValue": true
            }
          ]
        }
      ]
    }
  ]
}
```

With `includeQuantities`, each entity additionally carries `ifc:hasQuantitySets`
(`ifc:IfcElementQuantity` nodes with typed `ifc:IfcQuantity...` entries).

Document PDF exports appear in the status-bar Activity tray while the native
writer runs. Their rows record completion, missing-content warnings or failure.
The PDF writer has no native abort contract, so its row offers no Cancel action.

## CSV Export

The web viewer’s entities, properties, quantities and spatial hierarchy CSV commands
share the same handler across the ribbon, command palette and mobile toolbar.
They export the active model with pending native edits applied. In a federation,
the Activity subject and existing export toast state that other loaded models
are excluded. Each invocation has its own Activity row; Completed follows browser
publication and Failed records writer or publication errors. Exports can finish
after their initiating controls close. The Rust CSV writer has no abort contract,
so these rows offer no Cancel action. An unavailable source creates no job.

Export tabular data for spreadsheet applications:

CSV is produced in Rust (`ifc-lite-export`) via `GeometryProcessor`. The `mode`
selects the table; `includeProperties` adds flattened `Pset_Prop` columns to the
entities view.

Every property kind is exported, in CSV and in the JSON, JSON-LD, IFCX, USD,
Parquet (BOS) and Python outputs built on the same model. An
`IfcPropertySingleValue` keeps its typed value. An enumerated, list, bounded,
table, reference or complex property is written as the display string the
viewer shows (`A, B`, `2 [1 – 5]`, `Table (2 rows)`, the referenced object's
name), typed as text, with its value type set to the members' shared type tag
or else the property class (`IFCPROPERTYTABLEVALUE`, ...). Before this,
only single values were exported, and sets lost their other entries without
a warning.

Usage:

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';

const gp = new GeometryProcessor();
await gp.init();
await gp.ensureExtras();

// mode ∈ 'entities' | 'properties' | 'quantities' | 'spatial'
const entitiesCsv = gp.exportCsv(bytes, 'entities', ',', /* includeProperties */ true);
await saveFile('entities.csv', entitiesCsv);

const propsCsv = gp.exportCsv(bytes, 'properties');
await saveFile('properties.csv', propsCsv);

const quantsCsv = gp.exportCsv(bytes, 'quantities');
await saveFile('quantities.csv', quantsCsv);

// Spatial-hierarchy outline (expressId, globalId, name, type, parentId, level)
const spatialCsv = gp.exportCsv(bytes, 'spatial');
await saveFile('spatial.csv', spatialCsv);
```

### CSV Output Example

The `entities` mode emits the fixed columns
`expressId,globalId,name,type,description,objectType,hasGeometry`; with
`includeProperties`, each property becomes a flattened `Pset_Prop` column.
Two sets can flatten to the same name (`Pset_A` + `B_C` and `Pset_A_B` + `C`);
the later column then gets a ` (2)` suffix so no two columns merge:

```csv
expressId,globalId,name,type,description,objectType,hasGeometry,Pset_WallCommon_IsExternal,Pset_WallCommon_FireRating
123,2O2Fr$t4X7Zf8NOew3FL9r,Wall-001,IfcWall,,,true,true,60
456,3P3Gs$u5Y8Ag9PQfx4GM0s,Wall-002,IfcWallStandardCase,,,true,false,30
```

## IFC Export

Export back to IFC format for roundtrip workflows and interoperability with other BIM tools:

```typescript
import { StepExporter } from '@ifc-lite/export';

const exporter = new StepExporter(dataStore);

// Full export (schema is required; conversion runs when it differs from the source)
const result = exporter.export({ schema: 'IFC4' });
await saveFile('model.ifc', result.content);  // result.content is a Uint8Array

// Visible-only export (exclude hidden entities)
const visibleResult = exporter.export({
  schema: 'IFC4',
  visibleOnly: true,
  hiddenEntityIds: hiddenSet,       // Set<number> of local expressIds
  isolatedEntityIds: isolatedSet,   // Set<number> | null
});
await saveFile('visible_only.ifc', visibleResult.content);
```

To bake in pending property edits, pass the `MutablePropertyView` from
`@ifc-lite/mutations` to the constructor; `applyMutations` defaults to true
when a view is provided (see the [Property Editing guide](mutations.md)):

```typescript
const edited = new StepExporter(dataStore, mutationView)
  .export({ schema: 'IFC4', applyMutations: true });
```

`exportAsync(options)` yields while writing large files. It captures the edits
after the initial preparing and entities progress callbacks. For an upload that
must match the edits at the instant of confirmation, use
`exportSnapshotAsync(options)`. It takes one snapshot before its first pause
and writes in batches without progress callbacks.

For quick scripts there is also `exportToStep(dataStore, options?)`, which
returns the STEP text as a string (defaults `schema` to the source model's own
schema, so a round-trip preserves it; pass `schema` explicitly to convert.
Prefer `StepExporter` and its `Uint8Array` output for very large files).

#### Include simplified geometry with other edits

`DemeshSession` meshes the file itself. To reuse meshes you already hold, pass
them with the `coordinateInfo` of the same load, from its `complete` event or
the `process()` result:

```typescript
import { DemeshSession } from '@ifc-lite/export';
import { GeometryProcessor } from '@ifc-lite/geometry';

async function simplifyLoaded(bytes: Uint8Array, geometryProcessor: GeometryProcessor) {
  const { meshes, coordinateInfo } = await geometryProcessor.process(bytes);
  const session = new DemeshSession(bytes, { meshes, coordinateInfo, geometryProcessor });
  const { renderMeshes } = await session.simplify([42]);
  return { session, renderMeshes };
}
```

`coordinateInfo` says how far the load moved the meshes towards the origin. If
you move them again, for example to align several models, include that move. For
meshes that were never moved, pass
`{ originShift: { x: 0, y: 0, z: 0 }, wasmRtcOffset: { x: 0, y: 0, z: 0 } }`.

| You pass with `meshes` | Result |
|---|---|
| `coordinateInfo` from a load, or with both shifts stated | taken as it is |
| `coordinateInfo` with a shift left out, `originShift` alone, or neither | the session compares your meshes with the file. It throws an error if most of them, moved back by what you stated, are not where the file puts them |
| `originShift` alone that fits about as well in both axis systems | error |
| `originShift` and `coordinateInfo` with different shifts, zero included | error |

The `meshes` must come from a load of exactly the bytes you pass. After an
export, load the new file again before you simplify it: an exported wall has its
holes in its own shape, and the session cannot always tell that older meshes lack them.

A complete `coordinateInfo` is trusted. If it is wrong, for example from another
load or without a move you made yourself, elements without openings are written to the wrong place.
The same applies to a single mesh you moved, unless the session has loaded the file.

The simplified shape of an element replaces its openings, so it must have them
cut out. For elements with openings the session therefore simplifies the mesh of
its own load of the file, not yours: the result describes the file, not the supplied mesh.
`renderMeshes` has that shape in the frame of your meshes, and
`trisBefore` counts its triangles. Its colour comes from the file too. Pass the `geometryProcessor` that made your
meshes to get curves in the same `tessellationQuality`. An element that is not in
your `meshes` is not simplified.

The session loads the file at most once for this and for the comparison above, in
the first `simplify()` that needs it. That takes as long as `process()`. With a complete
`coordinateInfo` it is not needed while you simplify only elements without openings.
An element with openings needs it at every level, also at level 5.
Once the file is loaded, an element without openings whose mesh lies elsewhere
than in the file, or has another size, keeps its original shape.

So does an element with an opening the engine failed to cut.

Fewer triangles can also close a window or fill the rim of a round hole. If a level from 1 to 4
would put material into an opening, the element keeps the shape it has: the
original one, or that of the last level that worked. `session.levelOf(id)` tells which.
Another level may work, so pass one to `simplify()` to try it.

For levels 1 to 4 the session checks the original and simplified meshes.
It separates the closed convex solids of each opening, including solids that
touch along an edge. It clips the host faces against each solid’s interior
and uses the combined winding of all host colours to detect a solid that
the host completely encloses. The check allows 0.1 mm of plane error and
disregards material within the smaller of 5 mm and one tenth of the solid’s
minimum face-to-opposite-support distance.

If a cut cannot be verified, the element keeps its current shape. This includes
open meshes, non-convex solids such as an L-shaped opening, very thin solids,
and inputs that exceed the geometry work limit. A warning counts affected
elements by the first reason for each and lists up to 20 IDs. They appear in
`skipped` as `invalid-geometry`. Level 5 makes a box without holes. An opening
whose shape was removed by an earlier export provides nothing to check.

An opening keeps its original shape as long as an element it cuts does. This is
decided when you export, so the order of your `simplify()` calls does not matter.
`exportIfc()` lists such openings in `report.skipped` and `report.warnings`.
`getSimplifiedGeometry()` leaves them out with a console warning.

After `session.simplify(expressIds)`, call `session.getSimplifiedGeometry()` to take a
read-only snapshot of the current replacements. It copies the positions,
triangle indices and colors without running simplification again. Positions
are in each element's local IFC coordinates and file units. The snapshot is
empty before the first successful simplification. A later `reset()` affects
only future snapshots.

Use the same model and local express IDs as the session. Start with a fully
indexed IFC4 or IFC4X3 store and your existing mutation view. For IFC2X3,
convert to IFC4 and reparse before applying edits. The tessellated replacement
requires IFC4 or later.

```typescript
import { applySimplifiedGeometry, type DemeshSession, StepExporter } from '@ifc-lite/export';
import { StoreEditor } from '@ifc-lite/mutations';

function exportWithSimplifications(session: DemeshSession) {
  const editor = new StoreEditor(dataStore, mutationView);
  const report = applySimplifiedGeometry(dataStore, editor, session.getSimplifiedGeometry());
  const result = new StepExporter(dataStore, mutationView).export({
    schema: dataStore.schemaVersion, applyMutations: true,
  });
  return { report, result };
}
```

This adds the replacements to the view alongside pending edits. Apply them
once per export view and inspect `report.skipped` and `report.warnings`.

The simplified shape of a wall replaces its openings too, so they must not cut it
again. `applySimplifiedGeometry` cannot see whether shapes of your own contain
the cuts. Pass `stripOpenings: false` if they do not. An opening that a window, a door or a property set refers to stays in
the wall with its properties but without a shape. Its own size can then no
longer be read from the file. An opening nothing refers to is removed.
`report.strippedOpeningCount` counts records: one for an opening that stays
without a shape, two for a removed one, the opening and its relationship.

An opening keeps its cut if you moved it to another wall or edited the opening,
its placement or its geometry. If you had simplified an opening whose shape you edited,
your edit is written and the simplified shape is left out. The simplified wall
can still contain the original cut. Check `report.warnings` before using the exported shape.

Resetting the session does not undo edits already applied to a view.

#### Negative quantities

Check `edited.stats.warnings` for rejected quantity edits. A length, area,
volume, count, weight or time must be at least zero. Both the TypeScript
and Rust STEP writers name the element, set and quantity for a set edit.
For a direct edit, the warning identifies the quantity record and its value
attribute, such as `CountValue`.
They keep the original value for a rejected edit and omit a rejected
addition to a set. If a newly created STEP record has a negative physical
quantity, the writer leaves its value unset (`$`) and reports the attribute.
Other members still export. An untouched negative value in the
file stays as it is, and IFC4X3 allows a negative `IfcQuantityNumber`.
IFCX applies the same rule before converting units. A rejected edit appears
in `stats.quantitiesLeftOut` with its `warning`, even when the original value
is still present in the export.

#### Whole-number properties

A property such as `IfcInteger` holds whole numbers only. When an edited value
has a fraction, the export writes it rounded and goes through. Halves go up,
towards positive infinity, so a negative half gets closer to zero:

| Value | Written |
| --- | --- |
| `2.4` | `2` |
| `2.5` | `3` |
| `-2.5` | `-2` |
| `-2.6` | `-3` |

A value that cannot be written as a whole number (from 1e21, or text that is no
number) is left out: the property is written without a value. A type that allows
a fraction, such as `IfcCountMeasure` in an IFC4 file, keeps it.

Counts depend on the schema of the exported file. IFC4X3 allows whole numbers
only, so an `IfcQuantityCount` or `IfcCountMeasure` is written as `3` there and a
fraction is rounded and listed. IFC2X3 and IFC4 write `3.` and keep a fraction. A
count quantity from 1e21 cannot be written in IFC4X3 and is an error. In a
merge the schema of the merged file decides.

The same holds for a value set directly on a record (`setAttribute`,
`setPositionalAttribute`, `createEntity`), if the attribute holds whole numbers
only, such as `CreationDate` of `IfcOwnerHistory`, or a list of them, such as
`RefLatitude` of `IfcSite`, or if the value is given with such a type: `{ typed: { type: 'IfcInteger', value: 2.5 } }`. With a type, a value
that cannot be written as a whole number is an error.

Every value changed this way has its own line in `result.stats.warnings`, with
the element and the property. For a value set directly on a record, it names the
record and the attribute instead. Text is compared by the number it states: `"5.0"`
written as `5` is no change, `"1.00000000000000001"` written as `1` is one:

```typescript
import { StepExporter } from '@ifc-lite/export';

const edited = new StepExporter(dataStore, mutationView).export({ schema: 'IFC4' });
for (const { entityId, message } of edited.stats.changedValues ?? []) console.warn(entityId, message);
// 10 Property 'Layers' in 'Pset_A' of #10 (2Z2BGIG3j5fRzbeoRb82Lt): 2.5 was written as 3, because this property holds whole numbers only.
```

`stats.changedValues` holds only these changes. `entityId` is the element or type
of a property, or the record itself for a value set directly on one. `recordId`,
`attribute` and `written` say where the value is and what was written (`null` if
it was left out). The Rust writer returns the same lines from
`exportStepWithWarnings`. `exportToStep` returns the text alone, so use `StepExporter` to
see them. A merged export (`MergedExporter`) has these lines in `stats.warnings`
only, without `changedValues`. It puts the name of the model in front of each line,
and lists only values that are in the merged file. In the same way it lists each edit
of a model that was not written, and each relationship or style that was left out
because a deleted entity left nothing it could refer to. If an edited model has two
records under one id, a line says that only the last one was written.

#### Quantities the target schema does not have

`IfcQuantityNumber` exists from IFC4X3 on. An export to IFC2X3 or IFC4 leaves such
a quantity out, also when it converts an IFC4X3 file, and removes a quantity set
that has nothing else in it. Each one has a line in `result.stats.warnings` with
its set, name and value:

```text
Quantity 'Ratio' in 'Qto_A' of #10 (2Z2BGIG3j5fRzbeoRb82Lt): 0.5 was left out, because IFC4 has no IfcQuantityNumber.
```

Export to IFC4X3 to keep it. A file saved in its own schema keeps such a record if
it was already in there.

#### Warnings about single records

`stats.recordWarnings` says which records a line in `stats.warnings` is about,
such as an edit that was not written or a relation that was left out. It has one
entry with `recordId` and `message` for each record. If you remove records from
the exported file, drop a line when all its records are gone. An entry with
`elementGroup: true` belongs to a line about a group of elements, such as those
with a unit that was not written: the line can name only the first few, and has
an entry for each of them. A line that is neither here nor in
`stats.changedValues` is about the whole file, or about records counted
together.

#### Warnings in another language

Match each entry in `stats.warningDetails` to its `stats.warnings` line by
`message`. For repeated lines take the entries in order. Two different quantities
can produce the same English sentence if their names contain the connecting words.
Use `params.name`, `params.holder` and `params.owner` when present to display the
original names. Never split a warning into fields.

The current writer also supplies details for omitted `IfcQuantityNumber` values
(`quantityAlone`, `quantityHeld`, `quantityOwned`, `quantityShared`), unwritten
units (`unwrittenUnit`, `unreadableUnit`), and type property sets it could not
update (`typeSetNoSlot`, `typeSetNoSource`). Structural conversion codes begin
with `struct`. Their `total` gives the number of records. A merged export can
report `mergeTaskFields` or `mergeScheduleFields` with the affected IFC attribute
names in `attributes`. Keep the original line for any code the application
does not recognize or any warning without details.

##### Reading warnings from earlier versions

The lines in `stats.warnings` are English. `stats.warningDetails` says which
warning a line is, so that an application can write it in its own language. Each
entry has the line as `message`, a `code`, and the values in it as `params`, such as
`{ code: 'georefMapUnit', params: { unit: 'VENDOR UNIT' } }`. `editsLeftOut` means that the
georeferencing edits were not written, for the reason in `code`. In a merged export,
`model` is the name in front of the line. A line of several sentences has the first
as `code` and `params`, and the others in `also`, each with its own `code` and `params`.

Most lines about a schema conversion have an entry, such as `enumOmitted`, `valuesDropped`
or `recordUndeclared`. So have the lines about records a merge combined, such as
`mergeStoreysMoved` or `mergeShapesDiffer`, and about records left out of the file:
`repeatedId`, `featureWithoutHost`, `relationshipWithheld` and `styleWithheld`. `count` is
the number the line gives. A list such as `sites`, `ids` or `storeys` has no English words
in it. Where the English line words the list differently, that text is in `listEn`.

Warnings about georeferencing and map units have an entry too, and in a merged
export the notes about the schema and the georeferencing of a model that was converted to
the first model's length unit, and the warnings that merged models have different units.
`mergeFederated` means that models were kept as their own projects: `count` is their
number, and `units` lists `length`, `plane angle`, `area` or `volume`, separated by `, `.
`mergeUnitsNotConverted` means that models were merged although units such as `MASSUNIT`
differ; its `units` lists those IFC unit types. All other lines have no entry, such as the
reasons why `normalizeMapGeometry` left a model as it is. Show the English line for them.

If a deleted `IfcProject` leaves contents behind that are now read in another length unit,
each line about it has an entry: `deletedProjectElements` for elements, `deletedProjectMap`
for a map conversion, and `deletedProjectUnknownUnit` and `deletedProjectMapUnknownUnit` if one
of the units cannot be read.
`project` names the deleted project, `unit` is the unit of the numbers and `readIn` the one
they are now read in. `factor` is how many times the real size they then have, and `total`
is the number of elements.

Besides these, lines about single edits and records have an entry: values written rounded
or left out (`propertyRounded`, `attributeNotWhole`), schedule records IFC4 has no place
for (`scheduleNotConverted`, `scheduleAsTask`), edits a delta cannot carry
(`deltaAttributes`), and relationships that lost an element or a name (`typeAssignmentLost`,
`relationEditDropped`).

In `exportAnonymizedSubset`, codes for warnings specific to anonymization start with
`anonymize`. The function also appends any entries from `exportResult.stats.warningDetails`
to `stats.warningDetails`. Those entries keep their regular export warning codes.

A value whose name ends in `En` holds English words for the English line,
and another value gives the same without words. The lines about quantities left out have no
entry, nor have the lines about schedule records in a merged export.

#### Editing the coordinate reference system in STEP

For a model with an `IfcMapConversion`, a projected CRS edit in
`georefMutations` follows the conversion's `TargetCRS`. If the target is
missing, the exporter links the conversion to the only `IfcProjectedCRS` in
the file or creates one if there is none.

**Migrating to @ifc-lite/export 12.** A projected CRS edit can now cause
`StepExporter.export()` to throw. Catch the error and check
`isGeorefRefusal(error)` from `@ifc-lite/export`. Rethrow other errors.
Before retrying, correct the target or omit the projected CRS edit.

| Reason for refusal | How to proceed |
| --- | --- |
| The conversion targets another kind of CRS, such as `IfcGeographicCRS`. | Keep the existing CRS and submit only a position edit if that is the intended change. |
| The conversion has no live target and the file has several projected CRSs. | Set `TargetCRS` to the intended `IfcProjectedCRS` explicitly. |
| A positional edit clears `TargetCRS` or points it to a missing record. | Undo the positional edit or correct its reference. |

In a merged export, inspect `stats.warningDetails` for `editsLeftOut` and
the affected `model`. The corresponding codes are `georefDifferentTarget`,
`georefAmbiguousTarget` and `georefPositionalTarget`.

On an existing `IfcMapConversionScaled`, supply just the factors you want
to change. The exporter preserves the other axes. Creating a scaled conversion
requires finite values for all three factors. Supplying factors on an existing
plain `IfcMapConversion` leaves its class unchanged and produces a warning.

#### Save with source bytes preserved

Set `preserveSource: true` on `StepExporter.export()` or `exportAsync()` for a whole-file save to the loaded schema. When the loaded STEP file passes the Part 21 terminator tail check (`ENDSEC; END-ISO-10303-21;`), a save with no edits and no header overrides (including `timeStamp`) copies the original STEP file verbatim, including the header timestamp; missing terminators or header overrides on an unchanged save use the regular STEP writer. A single edit to a privately owned `IfcPropertySingleValue` can replace only the `FILE_NAME` timestamp (using `timeStamp` when supplied) and `NominalValue` in the original record. If the author, organization or description list in the header is empty, such an edit also writes `('')` instead of `()`, because STEP requires at least one entry there. Editing a shared set for one occurrence still uses copy-on-write so other occurrences retain their values.

The viewer uses `preserveSource: 'prefer'` for a whole-model STEP export to the loaded schema when geometry is included: explicit `description` and `application` values do not force a rewrite (they are ignored when the source save is eligible and applied only if export falls back to the regular STEP writer). Other explicit header overrides (`author`, `organization`, `authorization`, `originatingSystem`, `filename`, and `timeStamp` on an unchanged save), missing terminators, filters, normalization and schema conversion use the regular STEP writer.

#### Map units for interoperability

STEP export preserves authored map units by default. For a consumer that needs
metre-valued map coordinates, enable `normalizeMapUnitsToMetres` on a full
IFC4 or IFC4X3 export using the source schema:

```typescript
const metreMap = new StepExporter(dataStore, mutationView).export({
  schema: 'IFC4',
  normalizeMapUnitsToMetres: true,
});
if (metreMap.stats.warnings.length) {
  throw new Error(metreMap.stats.warnings.join('\n'));
}
await saveFile('metre-map.ifc', metreMap.content);
```

The exporter resolves the emitted model after session edits, changes
`IfcProjectedCRS.MapUnit` to a separate metre unit, and scales every referencing
`IfcMapConversion.Eastings`, `Northings`, `OrthogonalHeight` and `Scale` together.
An omitted `Scale` means 1 before conversion. The engineering geometry and
`IfcProject.UnitsInContext` remain unchanged, as do rotation and
`IfcMapConversionScaled.FactorX`, `FactorY` and `FactorZ`.

A missing map unit is resolved through the source context's owning project.
Ambiguous owners, unsupported or cyclic conversion units, invalid numeric
values, unsupported coordinate operations and retained WKT unit definitions
are preserved with warnings. A CRS shared by multiple operations changes only
when all those operations can be normalized safely. Delta exports and schema
conversions reject this option. Ordinary IFC file exports retain their original
map units unless this option is enabled.

#### Map rotation and scale for interoperability

`normalizeMapGeometry` is a separate, opt-in asynchronous compatibility export.
It requires a full IFC4 or IFC4X3 export using the source schema and a metre
map unit. Enable unit normalization first when the authored map unit differs:

```typescript
const compatibleMap = await new StepExporter(dataStore, mutationView).exportAsync({
  schema: 'IFC4',
  normalizeMapUnitsToMetres: true,
  normalizeMapGeometry: true,
});
if (compatibleMap.stats.warnings.length) {
  throw new Error(compatibleMap.stats.warnings.join('\n'));
}
await saveFile('compatible-map.ifc', compatibleMap.content);
```

Canonical Rust resolves the emitted model after edits. A rigid map rotation
with exactly unit physical scale moves into the original `IfcLocalPlacement`
roots. Child placements and all representation records remain intact, including
Body, Axis, FootPrint, Box, annotations, opening/fill relationships and supported
endpoint-local connection geometry. Root frames are cloned, so shared geometry
points and directions are not mutated. TrueNorth directions, including the
implicit +Y default, rotate into the new engineering frame using cloned metadata.
This metadata adjustment covers the coordinate-operation context and contexts
reachable from represented products. Unused definition contexts retain their
original TrueNorth and representation records.

TrueNorth, when provided, must have exactly two direction ratios under the
IFC4/IFC4X3 `North2D` constraint. Malformed metadata is refused atomically;
the ordinary edited IFC content is retained without normalization patches.

Non-unit uniform physical scale uses absolute logical product placements and
scaled `IfcMappedItem` representations: Body geometry, plus curve-only
representations such as an alignment's `Axis` or a `FootPrint`. Both paths
preserve physical map coordinates, logical placement origins, GUIDs, properties
and authored units. The remaining coordinate operation retains only
project-to-metre conversion. Exactly neutral rotation/physical scale preserves
the original operation and geometry; machine-epsilon sine roundoff with exact
neutral cosine/scale also remains untouched.

Both paths require one map conversion, one project, SI metre-based project units,
validated `IfcLocalPlacement` or `IfcLinearPlacement` chains and identity 3D
engineering contexts. Alignments and linear placements are supported on both
paths. The rigid path writes each reached linear placement as the equivalent
`IfcLocalPlacement` and refuses one without `PlacementRelTo`. The scaled path
composes the product's world frame through the chain, so it accepts linear
placements with or without a parent. It refuses one it cannot resolve, and one
whose `IfcAxis2PlacementLinear` sets `Axis` or `RefDirection`. The rigid path
also accepts identity 3D sibling contexts explicitly declared by that same
project, preserving the common Model/Plan engineering frame. Foreign contexts,
unknown placement or connection-geometry consumers, malformed metadata and
grid/structural consumers refuse atomically with explanatory warnings.
Represented products without placements are refused.

The scaled path additionally requires unambiguous representation ownership. A
type map no product instantiates is wrapped at type level with the same scale:
it keeps its ID and owner, and its authored origin and representation move into
a scaled inner map. An instance with an identity mapping target, or a target
written in the exported coordinates, then lands on the authored map
coordinates; a target copied with a translation from the original file does
not. Such a map nested inside another one is refused, because it would be
scaled twice, as is one whose mapped nesting leaves no room for both the
type-level wrapper and an instance. A type's `RepresentationMaps` may be a list
or a single bare reference, as geometry reads it; a typed wrapper such as
`IFCREPRESENTATIONMAP(#n)` or a non-reference member is refused rather than
skipped. The scaled path carries annotations, but refuses
voids/fills, shape aspects, non-Body representations with surface items (for
example annotation fills or bounding boxes) and other coordinate consumers it
cannot preserve. Its added wrapper requires fewer
than 31 existing mapped levels. The rigid path adds no wrapper: 31 mapped levels
can retain their original per-leaf styles; cycles, excessive depth and reference
work are still refused. Nonuniform scale remains unsupported.

Inspect warnings before sending the result to another service. Synchronous
export rejects this option. Ordinary exports preserve their existing coordinate
structure and bytes.

An `IfcRelDefinesByProperties` that names several sets becomes one relation per
set in IFC2X3, which has no `IfcPropertySetDefinitionSet`. IFC2X3 also lets only
one relation name a set, so when an IFC4 or IFC4X3 model is saved as IFC2X3,
relations to the same set (an element and its copy, for example) are written as
one relation that lists every element carrying the set. In the order of the
file, each relation keeps its record and `GlobalId` for the first of its sets
that no earlier one took; the `Name` and `Description` of a relation that is
left without a set are dropped with it, with a warning if the session edited
them. An element's sets can change places when an earlier relation takes over
one of them. If they have the same name, later relations that keep their order
take them instead, where the file has them. Otherwise an edit by that name can
reach a different one, and `stats.warnings` names the elements and the set. In IFC4
and IFC4X3, a relation the session created or edited (a copied, mirrored or
split element or room) writes them as `IFCPROPERTYSETDEFINITIONSET((#a,#b))`.

The Rust STEP export (`GeometryProcessor.exportStep`), the Rust merge (`exportMerged`) and
the TypeScript `MergedExporter` write the same IFC2X3 result for a relation of a source file
or merged model that names several sets, as `IFCPROPERTYSETDEFINITIONSET((#a,#b))` or as a
bare list: the relation keeps its record and `GlobalId` for the first untaken set, each
further untaken set gets a relation of its own right after it under a `GlobalId` derived
from the original's, and sets shared across relations are settled to one relation per set
(`PropertyDefinitionOf SET [0:1]`). A list of one set becomes a plain reference.

When downgrading IFC4 or IFC4X3 to IFC2X3, MEP occurrences that have a
native IFC2X3 base use that base: for example, `IfcDuctSegment` becomes
`IfcFlowSegment`. The conversion retains the product’s GlobalId, placement,
representation and relationship endpoints. Existing `IfcDuctSegmentType`
objects and their type assignments retain the duct classification. An
occurrence-only `PredefinedType` has no corresponding slot on the IFC2X3 base
and is dropped; the converter does not synthesize a type object.

When downgrading IFC4X3 to IFC4 or IFC2X3, concrete facilities (`IfcBridge`,
`IfcRoad`, `IfcRailway`, `IfcMarineFacility`) map to `IfcBuilding`, and
facility parts (`IfcFacilityPart`, `IfcFacilityPartCommon`, `IfcBridgePart`,
`IfcRoadPart`, `IfcRailwayPart`, `IfcMarinePart`) map to `IfcBuildingStorey`.
Shared attributes from `GlobalId` through `CompositionType` — including any
existing `ObjectType`, placement, representation and relationship endpoints —
survive by name, while target-only elevation and address slots are written `$`
(with IFC2X3 required-slot fills still applying to an unset `OwnerHistory` or
`CompositionType`). Facility-only `PredefinedType` and `UsageType` attributes
have no slot on `IfcBuilding` or `IfcBuildingStorey`; when populated they are
omitted rather than copied into an elevation slot, do not overwrite
`ObjectType`, and are reported through export warnings, Rust
`attribute_values_dropped` statistics, and `analyzeConversionLoss`.

#### Which schema identifier is written

A re-export that does not change schema keeps the source file's own
`FILE_SCHEMA` identifier verbatim (`IFC4X3_ADD2`, `IFC2X3_TC1`, …). When ifc-lite
chooses the identifier itself (a schema conversion, a merged export, a model
authored with `IfcCreator`), it writes the family name, except for IFC4X3,
which it declares as **`IFC4X3_ADD2`** (ISO 16739-1:2024). ifc-lite writes the
IFC4X3_ADD2 attribute layouts, and IfcOpenShell (and so the buildingSMART
Validation Service) resolves a bare `IFC4X3` token to a later development schema
whose layouts differ, so the bare token would fail validation. The `schema`
option still takes `'IFC4X3'` (standard `_ADD`/`_TC`/`_RC` revisions such as
`'IFC4X3_ADD2'` are also accepted); only the header token differs. ifc-lite reads
both identifiers as IFC4X3.

Typed options accept common revision literals such as `IFC4_ADD2_TC1` and
`IFC4X3_RC10`. For dynamic targets, longer digit sequences or additional
revision suffixes, pass the `normalized` value returned by
`validateStepTargetSchema` from `@ifc-lite/data`. Each suffix requires
`ADD`, `TC` or `RC` followed by one or more ASCII digits.

STEP writers validate the target before writing output. Omit the target to
retain the source file's exact `FILE_SCHEMA` on a STEP round trip.

- TypeScript and the SDK throw for unsupported or blank explicit targets.
  The CLI reports an error and exits without writing the output file.
- The WASM entry points `exportStep` and `exportMerged` use the empty string
  (`''`) to request implicit schema selection. Unsupported nonempty targets throw.
- Rust writers returning `io::Result` report `InvalidInput`.
  `export_step_json` returns an error string in `Err`.
  `export_merged` returns an empty string on refusal. `export_merged_models`
  and `export_merged_with_stats` return empty output with details in
  `stats.warnings`.

For native IFCX, `exportIfcxToStep` creates an IFC4 header and accepts a
revision such as `{ schema: 'IFC4_ADD2_TC1' }`. When converting a mix of
native and STEP-backed documents, use `nativeSchema` with `schema` omitted
to select the native IFC4 revision while preserving existing STEP headers.
Supplying both options raises an error before the document is read.

### Visible-Only Export

When `visibleOnly` is enabled, the exporter:

1. Always includes infrastructure (units, owner history) and spatial structure
2. Checks each product entity against `hiddenEntityIds` / `isolatedEntityIds`
3. Walks `#ID` references transitively to include all dependent geometry, properties, and materials
4. Collects `IfcStyledItem` entities via reverse reference pass (preserves colors/materials)
5. Propagates visibility to hosted openings (`IfcRelVoidsElement`), projections (`IfcRelProjectsElement`) and surface features (`IfcRelAdheresToElement`): hiding a host excludes them, and isolating a host promotes them unless explicitly hidden in `hiddenEntityIds`. When a feature itself is selected in `isolatedEntityIds` (and not hidden) while its host is excluded, `StepExporter` and `MergedExporter` leave it out and record a warning in `stats.warnings` (prefixed with the model label in merged exports)

Supports every `IfcProduct` subtype declared in the IFC2X3, IFC4 and IFC4X3 schema tables, including IFC2X3-only products and infrastructure types (bridges, roads, railways, marine facilities). The set is derived from the schema tables, so it follows schema updates.

### Multi-Model Merged Export

Rust callers can use `ifc_lite_export::export_merged_models_to_writer` to write
a federation directly to a file. The merger keeps source bytes, record spans
and edits while it resolves cross-model relationships. Deferred schema conversions and
IFC2X3 placement or style repairs collect the records they need before writing
output. Memory use depends on the number and size of affected records. See the [Rust API](../api/rust.md) for error handling and coverage checks.

Merge multiple IFC models into a single file. The models are passed to the
constructor; `export()` (sync) or `exportAsync()` (yields to the event loop for
progress reporting, and required when any model carries pending mutation-view
edits to bake) takes the options. A model's `georefMutations` (the
`StepExportOptions` shape) are baked the same way, so they too need
`exportAsync()`; a refused or partial georeference edit is named in
`stats.warnings`.

```typescript
import { MergedExporter } from '@ifc-lite/export';

const exporter = new MergedExporter([
  { id: 'arch', name: 'Architecture', dataStore: store1 },
  { id: 'struct', name: 'Structure', dataStore: store2 },
]);
const result = await exporter.exportAsync({
  schema: 'IFC4',
  unitReconciliation: 'normalize',
  visibleOnly: true,
});
await saveFile('merged.ifc', result.content);
```

Use Rust’s `ifc_lite_export::try_export_merged` to handle merge failures with
`std::io::Result<String>`. Unsupported explicit `opts.schema` targets fail with
`InvalidInput` before output (`None` preserves the first model's exact
`FILE_SCHEMA`). If an IFC2X3 downgrade leaves an `IfcPropertyBoundedValue`
without either bound, the error identifies the record and `WR22` (`InvalidData`).
The string-returning `export_merged` logs the refusal to stderr and returns an
empty string.

#### Mixed units

A merged project has one unit assignment, the first model's. When a later model
has another length unit, or holds values in another plane angle, area or volume
unit, `unitReconciliation` controls the result:

| Mode | Behaviour |
|------|-----------|
| `'auto'` (default) | Unit-aware: models whose values can be read in the first model's units are unified; a differing-unit model is **federated** as its own `IfcProject`, with its own units, so its numbers keep their meaning. The output then holds more than one `IfcProject` (flagged in `stats.warnings`, with the units that differ), which strict validators reject. |
| `'normalize'` | Rescales the lengths, areas and volumes of a model in another length unit into the first model's units, then unifies it — the output is **one single-unit `IfcProject`** that opens correctly everywhere. `stats.normalizedModelCount` reports how many models were rescaled. It converts no angles, so a model with values in another plane angle unit is federated as in `'auto'`. Areas and volumes of a model that shares the first model's length unit are merged unconverted, with a warning. |
| `'assume-shared'` | Forces one project without rescaling. Use only when units are already normalised; mixing real units this way mis-scales geometry. |

An undeclared unit is read as SI: radians, square metres, cubic metres. Conversion
factors that agree to 0.1 % are the same unit, since files round them (a degree as
`1.745E-2`). Two declared units without a readable scale are the same when they
have the same name.

A different plane angle, area or volume unit only counts when the later model
holds a value in it, since otherwise nothing can be misread. Angles are typed
angle values, the parameters of trimmed curves other than lines, and angle
attributes such as those of revolved solids, sloped profiles and alignment
segments. A curve drawn on a surface other than a plane also counts, since on a
cylinder one of its coordinates is an angle. Areas and volumes are typed values and quantities. In doubt the unit
counts as used. The conversion factor of a unit is not a value. When a later
model is itself a merged file with several projects, each of them has to fit;
`'normalize'` rescales such a file only if its projects share these units.

Other units (mass, time, force, pressure, power, flow, temperature, currency, ...)
do not keep a model apart, and **no mode converts their values**: a model in grams
merged into one in kilograms keeps its numbers. `stats.warnings` names the unit
types in which the models differ. So does an area or volume unit that `normalize`
leaves unconverted because the length units agree.

ifc-lite resolves each element's length and plane-angle units from its owning
`IfcProject` across the native engine, browser WASM pre-pass/batching, symbolic
2D output, grid/alignment overlays, quantities, lists, and measurements. Normal
parsed loads (including cached files and server loads) draw every project at its
own scale and do not show a mixed-unit warning. The viewer picks one local origin
for the whole file and reads each project's coordinates in that project's own
units.

The readers beside the 3D view follow the same rule: section and floor plan
lines, alignment sampling, authored quantities, costs, structural glyphs, the
section, LOD0 and simplified-mesh exports, the Honeybee, Dragonfly, Rhino and
Radiance exports, the rebar schedule, the extrusion reader, drawing annotations,
and the placements, storey heights and layer thicknesses in server data. Merging
a model into such a file adds nothing to a site, building or storey of a project
with other units, unless `unitReconciliation` is `'assume-shared'`. Two
features work in one unit only and refuse instead of guessing: appearance editing
leaves out elements of a later project with other units, and the flood check
refuses a file whose projects have different length units.

Read-only streaming of huge files also draws every project in its own units, by the
same rule. To tell which project an element belongs to, the viewer reads a file
with projects in different units twice more when it is first opened. The saved
index keeps the result. A toast and the **Load report** still warn in two cases:
a length or angle unit of a project cannot be read, so that project is drawn in
the units of the first one, or the file has more relationships or projects than
the viewer can tell apart, so everything is drawn in one unit.

While such a file opens, the first picture leaves out elements whose unit is not
known yet; they appear with the full scan. A file whose first project has no
usable length unit is refused, as a file with one project is.

#### Spatial matching strategy

By default, `IfcSite`/`IfcBuilding` are matched by Name (case-insensitive),
falling back to unifying a lone instance in each model when no name matches;
`IfcBuildingStorey` is matched by Name, falling back to Elevation. A container
that repeats a GlobalId of the first model is that container, unless either
model gives the GlobalId to two containers of the type. Containers that repeat a
Name pair up in file order. To pin down the exact strategy — mirroring IfcOpenShell/BlenderBIM's
"Merge Projects" recipe — pass:

```typescript
import { MergedExporter } from '@ifc-lite/export';

const exporter = new MergedExporter([
  { id: 'arch', name: 'Architecture', dataStore: store1 },
  { id: 'struct', name: 'Structure', dataStore: store2 },
]);

const result = exporter.export({
  schema: 'IFC4',
  mergeSites: 'single',              // 'single' | 'by-name'
  mergeBuildings: 'by-name',         // 'single' | 'by-name'
  mergeStoreys: 'by-name-then-elevation', // 'by-name' | 'by-elevation' | 'by-name-then-elevation'
});
```

`'single'` ignores Name and unifies iff each model contributes exactly one
instance of that container type. `'by-name'` requires a Name match with no
single-instance fallback. All three fields are optional; omitting one keeps
the pre-existing combined heuristic for that container type.

Storeys only match inside their own building: a building that is kept apart
keeps its storeys, even when the first model has storeys of the same names. An
IFC4X3 facility such as `IfcBridge` places its storeys as a building does, but is
itself only unified by GlobalId. A repeated GlobalId does not decide when the two
storeys agree in neither name nor height and another storey of the matched
building agrees in both, as in two projects made from one template; `'by-name'`
asks for the names only. A container
whose GlobalId does not decide, and that matches nothing else, is written on its
own with a new GlobalId. All names are matched before any elevation is looked at.
Where a building repeats a name, the storeys closest in elevation pair up first;
of equally close ones the lower storey, then the one whose GlobalId sorts first.
By elevation, two storeys
are one when each is the other's single nearest and they are at most 0.5 m
apart, whatever the model's length unit; two equally near storeys match neither.

By default, elevations overrule names in a building whose names are shifted: the
later model has "Level 0" to "Level 2" where the first has "Level 1" to
"Level 3". That is, elevations match more storeys of the building than names do,
and a storey without a namesake, in either model, stands where one is whose
namesake is at another height. Where names match as many storeys as elevations,
the names decide and the merge warns: names and elevations alone cannot tell a
shifted name from another height zero.

`stats.warnings` lists the storeys that joined one at another height: any
difference from 1 mm for storeys of different names, more than 0.5 m for storeys of one
name. `'by-name'` uses heights only to choose between storeys of one name, and does not
warn.

#### Dropping empty containers

Matching decides which containers *are the same*; it says nothing about the ones
that end up holding nothing. `dropEmptyContainers` is the recipe's other step:

```typescript
import { MergedExporter } from '@ifc-lite/export';

const exporter = new MergedExporter([
  { id: 'arch', name: 'Architecture', dataStore: store1 },
  { id: 'struct', name: 'Structure', dataStore: store2 },
]);

const result = exporter.export({ schema: 'IFC4', dropEmptyContainers: true });
console.log(result.stats.droppedContainerCount);
```

An `IfcSite` / `IfcBuilding` / `IfcBuildingStorey` / `IfcSpace` is empty when it
contains no surviving element (`IfcRelContainedInSpatialStructure`), directly
aggregates no surviving non-spatial object, and transitively aggregates no
non-empty spatial child. `IfcProject` is never a candidate. Note this makes a
room with no element inside it a candidate: spaces are usually contained by a
storey, not by their own contents.

Emptiness is judged on the **merged** model, after visibility filtering and
spatial unification — a container that only a later model fills is kept. The
dropped containers are excluded from the merge plan rather than deleted
afterwards, so nothing is ever written referencing them: a relationship that
named one is narrowed, and one left with no subject is dropped with it. A
dropped container's own placement / representation entities are left behind
unreferenced (valid STEP, just inert). The flag is off by default, and a merge
with nothing to drop produces byte-identical output either way.

The CLI exposes the same step as `ifc-lite merge … --drop-empty-containers`, and
the native (Rust) merge as `MergedOptions::drop_empty_containers`.

`'normalize'` rescales all `IfcCartesianPoint`/`IfcCartesianPointList` coordinates,
scalar lengths (extrusion depths, profile dimensions, radii, thicknesses, storey
elevations, `IfcVector.Magnitude`, CSG primitive sizes), `IfcLengthMeasure`
property values and `IfcQuantityLength`. Areas and volumes are converted by their
own declared `AREAUNIT`/`VOLUMEUNIT` ratio, but only when the length units differ:
a model in the first model's length unit is unified unscaled, so its areas and
volumes are misread if only those units differ. Angles, ratios, counts, unit
definitions and georeferencing offsets are left untouched. Length attributes
specific to IFC4X3 (alignment / linear referencing) may not be rescaled — a
`stats.warnings` advisory flags this.

### Anonymized Isolated Export

Some parsing or geometry bugs only reproduce on a client's actual model, which
cannot be shared for debugging. The anonymized isolated export picks the
offending object(s), expands the selection to the context a reproduction
needs (host wall, openings/fillers, projections, surface features, the
storey/building/site/project chain, type objects, materials, aggregate
parents/children), and exports **only** that subset with every project-identifying signal removed — while keeping
the geometry-relevant local transformations (placement rotations,
non-orthogonal cuts) so the bug still reproduces:

```typescript
import { collectRelatedEntities, exportAnonymizedSubset } from '@ifc-lite/export';

// Seed selection: e.g. the window an offending model fails to parse around.
const seeds = new Set([312]); // expressId(s) of the seed entity/entities

// Expand by relationship context: host, openings/fillers, projections,
// surface features, type, materials, and the spatial
// containment chain up to IfcProject (all on by default).
const related = collectRelatedEntities(store, seeds);

// Export exactly that subset, anonymized.
const result = exportAnonymizedSubset(store, related.all);
await saveFile('anonymized.ifc', result.content);

// Old GlobalId -> regenerated GlobalId, kept OUT of the exported file itself.
console.log(result.guidMap.size, result.stats.warnings);
```

`RelatedEntityOptions` toggles which relationship kinds `collectRelatedEntities`
expands (`IfcRelVoidsElement`, `IfcRelProjectsElement`,
`IfcRelAdheresToElement`, `IfcRelFillsElement`, `IfcRelAggregates`,
`IfcRelNests`, `IfcRelDefinesByType`, `IfcRelAssociatesMaterial`,
`IfcRelContainedInSpatialStructure`, `IfcRelDefinesByProperties`, and a
bounded `IfcRelConnectsPathElementsDepth`) and how far; `IfcProject` is
always included regardless of any toggle. `AnonymizeOptions` toggles what
`exportAnonymizedSubset` scrubs — every field defaults to the
maximally-scrubbed direction, so the call above with no options is the
intended common case:

| Kept by default | Removed/replaced by default |
|---|---|
| `PredefinedType`, enum-valued attributes | `Name`/`LongName`/`Description`/`Tag` on `IfcRoot` → `<IfcType>-<n>` pseudonym (`pseudonymizeNames`) |
| Materials, representation, styles (their geometry/colour values) | `ObjectType`, `IfcTypeObject.ApplicableOccurrence`, `IfcElementType.ElementType`, `IfcProject.Phase`, and quoted `Name`/`LongName`/`Description`/`ProfileName`/`LayerSetName`/`Category` on non-`IfcRoot` entities — surface styles, materials, layers, profiles, colours (`pseudonymizeAllNames`) |
| Units, geometric contexts, `RepresentationIdentifier` (`Body`, `Axis`) | `GlobalId` (regenerated; old→new in `result.guidMap`, never in the file) |
| `preprocessor_version` (ifc-lite) | `IfcPropertySet`/`IfcElementQuantity` (unless `keepPropertySets`) |
| `IfcApplication.ApplicationFullName` / `ApplicationIdentifier` | Root placement translation (rotation/`Axis`/`RefDirection` kept) |
| Only the storeys/buildings the selection actually sits in (siblings are not pulled in) | `IfcMapConversion*`/`IfcProjectedCRS`, `IfcSite`/`IfcBuilding` address & georeferencing fields |
| | `IfcPerson`/`IfcOrganization` fields, `IfcOwnerHistory` dates (`CreationDate` → 0, `LastModifiedDate` → `$`), `IfcApplication.Version`, STEP header author/organization/authorization/`originating_system` (`scrubOwnerHistory`) |
| | `IfcMonetaryUnit.Currency` → USD (`neutralizeCurrency`) |

The authoring tool's *name* is kept by decision (it is debugging signal) but
its version/build string is not — vendors embed the licence region there
(`26.0.0 NOR FULL`). Property/quantity *names* are kept whenever
`keepPropertySets` is on; property/quantity *values* are never scrubbed,
whether the pset is kept or dropped — a kept pset carries them exactly as
authored, and a dropped one takes its values out of the file with it. The
tool name and a kept pset's values are the residual leak surface; review a
file before sharing it externally, and never name the download after the
source model.

The `IfcPropertySet`/`IfcElementQuantity` drop holds for `includedIds`
regardless of how it was built — `collectRelatedEntities`'s
`IfcRelDefinesByProperties` walk, or an id set assembled by hand — not only
the CLI's `--keep-psets` and the viewer's "Property sets" toggle, which
couple the same option to their own selection step. A dropped id is reported
in `result.stats.droppedPropertySetIds`. The CLI equivalent is
`ifc-lite anonymize` (see the [CLI guide](cli.md)).

## IFC5 (IFCX) Export

Export a parsed model as an IFC5 IFCX document (JSON with USD-style composition):

```typescript
import { Ifc5Exporter, exportIfcxToStep } from '@ifc-lite/export';

// geometryResult and mutationView are optional
const exporter = new Ifc5Exporter(dataStore, geometryResult);
const result = exporter.export({
  includeGeometry: true,     // USD meshes (default true)
  includeProperties: true,   // default true
  prettyPrint: true,         // default true
  preserveStep: true,        // requires original STEP source bytes for lossless IFCX -> STEP
});
await saveFile('model.ifcx', result.content);  // string; result.stats has counts

// Convert STEP-backed IFCX back to its preserved STEP schema (or native IFC5 to IFC4)
const restored = exportIfcxToStep(result.content);
await saveFile('restored.ifc', restored.content);
```

By default `onlyTreeEntities` is `true`, so IFC5 export writes elements and
spatial tree entities only; type objects (`IfcTypeObject` subtypes) and their
own `HasPropertySets` property and quantity sets are omitted unless
`onlyTreeEntities: false` is set (edited or explicitly isolated types are
reported in `result.stats.leftOutElements`).

To preview georeferencing edits for the default element-only export, pass
`onOmittedRecord` to `resolveIfc5Georeference` with the same `dataStore`,
`mutationView` and `georefMutations`. The callback receives each omitted STEP
coordinate operation, CRS or well-known text ID once, including unused alternatives.
The result's `leftOut` can report `recordEdits` without invoking the callback.
For example, changing the project length unit from millimetres to centimetres
prevents export of the map conversion, but a wall length of 2700.1 project units
is still exported as 27.001 m. Unit assignments and IFC2X3 georeferencing
properties can also affect exported values, so their edits still count.

Each federated parse or overlay addition captures its enabled layers before
reporting progress. An overlay added from a progress callback belongs to the
new result. The earlier result keeps its own tables and layer order. With all
layers off, the viewer can still export newly created elements to JSON and
IFCX. CSV, energy and anonymized IFC exports require a STEP source.
Enabling a layer in an IFCX model cannot supply those records.

A store built with `parseFederatedIfcx` and `buildIfcxDataStore` keeps the
composed layers, so export writes the strongest layer's
root values, including a null that clears one. A Name the session clears is
written as an empty string, so a reader does not take the old name from the
tree, and a later export of that file keeps the empty Name. An empty legacy
`bsi::ifc::name` stays empty on that later export, even beside a flat `Name`.
A flat root value
that is not text, such as a numeric `Tag` or `Name`, stays a property even
when a legacy `bsi::ifc::name` string is also present. An empty
`Description`, `ObjectType`, `Tag`, or `LongName` already in the file stays
written. In a STEP file, `''` means empty text and `$` means no value.

By default the file has the properties and quantities the official IFC5 schema
has a name for. `onlyKnownProperties: false` also writes the others, with their
set, type and unit. What IFCX cannot state is left out and named in the result,
as described below. Lengths, areas, temperatures and other measures from a STEP file
are written in SI units because IFCX has no project units. This includes measures
on types, even when the STEP header names IFC5. For example, 3000 mm become 3 m
and 20 °C become 293.15 K. In a file with several projects, the properties and
quantities of an element are converted with the units of the project it belongs
to, and units changed in the session count too. A unit that is not known is never
taken for SI: the value is left out and named. Lists and ranges are converted
number by number. A value whose unit was named in an edit keeps that unit. An official name such as `Height` is used only for a value
that is a length, or a range of lengths.
`result.stats.quantitiesLeftOut` lists each quantity that is not in the file, and
`result.stats.propertiesLeftOut` each property left out because of its unit or
value, such as a table, a range that would lose a bound, or a measure whose unit
is not known, with the reason.
With `changesOnly`, the old value of an edited property is removed from the source where
the file does not hold the new one under the same key.

An element in one colour is written as one mesh on its own node. An element whose
pieces have different colours or opacities gets one child mesh node per colour
(and a textured one gets a node per piece), so a fully transparent piece does
not hide the others. These child nodes have no class: readers show them as part
of their element. The order in which the pieces arrive in `geometryResult.meshes`
does not change the file. `stats.meshCount` counts the mesh nodes written.
A `changesOnly` file has no geometry, because its source keeps its own: with meshes
in `geometryResult` it needs `includeGeometry: false`, or the export is refused.

A full export of an IFCX file with ifcx-param data keeps that data (`ifcxparam::*`)
for every parametric element the session did not change: its inputs, its stamps, its
type, its stored shape and the definitions, so the file can be read again as
parametric. Such an element has its placement as `usd::xformop` and its stored shape
in child nodes, not a mesh at absolute coordinates. The stamps are checksums of the
inputs and the shape, so after any edit of an element, also of a property, the file
has none of this data for it. The same goes for an element that `geometryResult`
shows in another place or shape than the stored one or with a texture, that has another
mesh beside its stored shapes, or whose stamps do not fit its inputs, and for all elements when the project is not in the file, or with
`includeGeometry: false`, `includeProperties: false`, `onlyTreeEntities: false` or a
`stripPathPrefix` that changes their paths. `result.stats.parametricDataLeftOut`
names each of them. They are written like any other element.

The file has the georeferencing of the model as `ifclite::georeference::v1`, on the
`IfcProject` node or on the node an IFCX source has it on. If the session deleted
that node, a full file has it on the project. Edits passed as
`georefMutations` are merged over it, unless `applyMutations` is `false`. A
`changesOnly` file holds it only when an edit changes it. IFCX geometry is in
metres, so the offsets and `Scale` are converted to metres. As in the viewer, a
map unit the source does not state is read as metres, or as the project unit for
the IFC2X3 `ePset_MapConversion`.

The format holds an EPSG code and one map conversion. `result.stats.georeferencingLeftOut`
says what is missing, with a `reason` and the IFC attributes:

- Nothing is written when the name of the reference system has no EPSG code or
  several (`EPSG:2056+5728` is two), when it is a geographic system, when a part of it or `Eastings`,
  `Northings` or `OrthogonalHeight` is not stated, when the map unit cannot be converted,
  when `Scale` is not above 0 or a factor is 0, when the X axis has no direction, or when the factors of an
  `IfcMapConversionScaled` differ by axis. An unset axis or `Scale` takes the default of IFC.
  A geographic source is written once its name, `Eastings`, `Northings` and a height other than 0
  were all edited.
- Nothing is written when the session edited the IFC records the values were read
  from, for example with `setAttribute` on the `IfcMapConversion` or on the length
  unit of the project. Use `georefMutations`.
- The description, geodetic and vertical datum, projection and zone of the
  reference system have no place in IFCX. They are listed only when they were
  edited, and a well-known text whenever the source has one.
- The latitude and longitude of `IfcSite` are not written, and not listed.

When `exportIfcxToStep` receives a native IFCX document without `ifclite::step::*`
provenance, it writes schema-valid IFC4 STEP entities (spatial hierarchy,
concrete IFC4 product classes, `IfcTriangulatedFaceSet` meshes, surface styles,
materials, property sets, and georeferencing) plus a compact
`IfcLite_IfcxDocument` property set on `IfcProject` referencing the native
`IfcTriangulatedFaceSet` records. Re-exporting that STEP model with
`Ifc5Exporter.export({ preserveStep: true })` re-hydrates those meshes and
restores the exact IFCX document while reconciling pending `MutablePropertyView`
attribute, property, property-set, and entity-deletion edits.

With `visibleOnly`, openings, projections and surface features follow their host
as in the [visible-only export](#visible-only-export) of an IFC file. An opening
itself is written only with `onlyTreeEntities: false`; otherwise
`stats.leftOutElements` names it with `reason: 'opening'` when its host is in
the export. When a selected, non-hidden opening, projection or surface feature
is left out because its host element is excluded, `stats.leftOutElements` names
it with `reason: 'host-excluded'`. With `changesOnly` each edited element counts
for itself.

A single integer value beyond 2^53, such as `1234567890123456789`, keeps every
digit. Under a pset-qualified key
(`onlyKnownProperties: false`) the file holds the integer as text,
`{ "type": "IfcInteger", "value": "1234567890123456789" }`. An official
`bsi::ifc::prop::*` key holds a bare value, so there it is a JSON number with
all digits. `JSON.parse` rounds such a number, so `result.stats.roundedIntegers`
lists each one; `valueLost: true` marks an integer that the session itself held
only as a rounded number.

`parseIfcxJson` from `@ifc-lite/ifcx` reads such integers with all digits, where
`JSON.parse` rounds them. It does so for properties: `bsi::ifc::prop::*` and
`user::*` keys, and integer records under pset-qualified keys. Quantities, also
those under a flat key such as `bsi::ifc::prop::Count`, and values under any
other key, such as `vendor::serial`, are read as `JSON.parse` reads them.
`parseIfcx`, `parseFederatedIfcx` and `exportIfcxToStep` use it. For
content-addressed layer files, `parseIfcxLayerJson` (used by `ifc-lite layer`,
the layer registry, and the viewer's layer client alongside `stringifyIfcx` and
`canonicalizeLayer`) keeps the digits of bare flat/user integers, quoted integer
records, and non-round-trippable unquoted typed integers while preserving
unquoted typed numbers whose JSON spelling already round-trips through JS
`Number` so existing stored layers keep their `blake3` layer IDs.

A bounded numeric property with a lower and an upper bound is written as text,
for example `9 [1 – 9]`, also under an official key. With a single bound it is a
number.

A Rust-side variant is also available as `GeometryProcessor.exportIfcx(bytes, onlyKnownProperties?, pretty?)`.
It does not write georeferencing, and its numbers are in the units of the IFC file.
It has no `result.stats`. When property sets of one element give an official
property different values, it writes each value under its pset-qualified key as
well, also with `onlyKnownProperties: true`. A second set of the same name with
other values is written as `<Pset> (2)`.

The low-level `IfcxWriter` in `@ifc-lite/ifcx` accepts an optional
`effectiveSpatialEdges` array when exporting a live `mutationView`. Supply the
complete current `IfcRelAggregates`, `IfcRelNests`, and
`IfcRelContainedInSpatialStructure` edge set as `{ sourceId, targetId,
relationshipType }` records. This replaces the parsed `spatialHierarchy` for
child links, so containment edits appear in the IFCX file. The writer reports
an error if it detects an edited spatial relationship without these edges.

`IfcxWriter` writes each property as `user::<Set>::<Name>`. The set name ends at
the first `::`, so a property name may hold any text. A set name that contains
`::`, ends in `:` or is empty follows a further `::`, with `:` as `%3A` and `%`
as `%25`: property `C` of the set `A::B` is `user::::A%3A%3AB::C`. `parseUserKey`
reads both forms, and the set opens as `User <Set>`.

### Editing parametric IFCX objects in a draft

Use `viewParamDraft(content, paths)` from `@ifc-lite/ifcx` to list the storeys,
types and embedded definitions and preview selected occurrences. Supply
`content.stack` in layer order, weakest first. Add either `content.draft` for
the overlay nodes or `content.state` for a complete IFCX file.

For a single file, pass both `retainParametric: true` and `retainDraftSource: true`
to `parseIfcx`. If the model has parametric occurrences, `result.draftSource`
holds the original parsed file, including which values came from a type.
Use `[result.draftSource]` as `content.stack` to edit it without parsing it again.

Call `await applyParamDraftOps(content, ops, host)` to prepare one batch of edits.
A `place` operation takes a storey path, a position and either a type path or a
definition. Positions are in metres in the storey's local frame with Z up.
Rotation is in degrees counterclockwise from above. Use `set_inputs` with input
ids and SI numbers or quantities such as `{ q: '900', u: 'mm' }` for a length.
In a full state, a null input removes the override. In an overlay, if the
underlying stack already states the input, a reset must write the inherited
value or default instead. Without either, the writer refuses that reset.
An existing schema retains its metadata. A conflicting data type or two
different declared quantity kinds cause the batch to fail.

Both operations require a `ParamWriterHost` with compatible value and geometry
evaluators. To embed a new definition, supply its `canonical` checker too.
The writer records package digests by input table name. A catalog reference
alone adds no package dependency. A `move` or `delete` needs no evaluator.

For local evaluation, initialize `ifcx-param` 0.6.1 and
`@ifc-lite/wasm/ifcx-param` in the calling thread. Import
`createLocalParamHost` from `@ifc-lite/param-runtime/local` and pass the
initialized modules as `createLocalParamHost(kernel, evaluator)`. Use a fresh
host for each batch and call `host.dispose()` in a `finally` block after
awaiting the writer. The host rejects calls for released files. For values
alone, `createLocalValues(evaluator)` needs only the initialized evaluator.

The caller owns the draft. Apply the returned `nodes`, `removed` paths and
`schemas` together, or use `layer` as the replacement overlay when working with
draft nodes. Nothing is published. A refused operation rejects the whole batch
with a `ParamDraftError` whose `index` is zero-based. Supply `content.isCurrent`
to detect a model or draft change during evaluation and check the same revision
again just before installing the result.

### IFCX with parametric products to IFC4 or IFC4.3

See [Parametric products in IFCX](parametric-products.md) for inputs, migration and validation.

`exportParametricIfcx` in `@ifc-lite/create` writes an IFCX file with
[ifcx-param](https://www.npmjs.com/package/ifcx-param) data as IFC4 ADD2 TC1 or
IFC4.3 ADD2. By default it uses the triangles stored in the file.

```typescript
import { exportParametricIfcx } from '@ifc-lite/create';
import type { IfcxFile } from '@ifc-lite/ifcx';

const layer: IfcxFile = JSON.parse(await file.text());
// The layers of one model, the weakest first.
const { content, issues } = await exportParametricIfcx([layer], { schema: 'IFC4X3' });
for (const { effect, path, message } of issues) console.warn(effect, path, message);
```

- Product types become `IfcSanitaryTerminalType` and the like, linked to their
  occurrences. Occurrences that show the same geometry share the representation
  maps of the type. A mirrored occurrence gets its own geometry.
- Clearance envelopes become a `Clearance` representation with one
  `IfcShapeAspect` each.
- A missing site, building or storey is added. An element that the file puts in no
  storey goes into the first one of its building, else of the first building, and
  `issues` names it. First is by the tree from the project down, with the children of
  a node by name in code point order, so `10` comes before `2`.
- Two exports of a model have the same GlobalIds, in both schemas.
- IFC attributes come from `ifcxparam::ifc` alone, and only those that
  ifcx-param lists as settable.
- A class or enumeration value that IFC4.3 deprecates is written as the one its
  documentation names instead, and reported: `IfcElectricDistributionBoard` as
  `IfcDistributionBoard`, a cable carrier `TEE` as `JUNCTION`. Without such a
  replacement the node is dropped when the validation service of buildingSMART
  refuses the value, and written as it is when only the documentation deprecates it.
- Values become properties with the IFC measure of their type: inputs after
  defaults, the outputs of a definition and other keys with `::prop::`. A value
  whose definition names a standard property goes there when the class, the
  predefined type and the data type allow it, and else into `IfcxParam_Values`
  with a report. The units are SI.
- The catalogue entry becomes `IfcxParam_Catalog` and
  `Pset_ManufacturerTypeInformation`, and an accessory an
  `IfcDiscreteAccessoryType` with one part at each occurrence. Classifications and
  the pinned definition become references. Manufacturer names, GTINs and model
  labels over 255 characters stay in `IfcxParam_Catalog` as text. The report
  lists each field omitted from the standard manufacturer property set.
- Ports become `IfcDistributionPort` with `IfcRelNests`, on the type too when all
  its occurrences have the same ports. IFCX port frames point outward. For a
  `SINK`, the exporter reverses both `Axis` and `RefDirection` after applying
  any reflection. This keeps the height direction (local Y) aligned with the
  connected `SOURCE` and leaves the port origin in place. `SOURCE` and
  `SOURCEANDSINK` keep their outward directions.
- A body in parts of several materials gets an `IfcMaterialConstituentSet`. The
  type has the material when all its occurrences are made of the same.
  A baked part without a `material` edge has the default of its input, and gets the
  material node of that input when it has the same URI. Otherwise it gets none, and
  not that of its element, and the report names it.
- An `IfcSpace` and a node without a class are not written. What stands below
  them goes into the storey around them, at the same place.

`issues` names every node that is not in the output (`dropped`), everything a
written node lost or has as something else (`loss`), and what a reader should
know about a node that is all there (`notice`). Edges that lead nowhere are in it
too. It leaves out what says how the file was made and nothing about the
building: embedded definitions, bake settings, stamps, the formulas of
`ifcxparam::bind` and `usd::usdgeom::visibility`. Nor does it name a `StandardCase`
class, which is written as its base: `IfcWallStandardCase` as `IfcWall`.

- An instance is dropped when its values changed after its geometry was stored,
  and when its class is not that of its type. Its error does not stop the export.
- A stored mesh that does not match its digest, or whose indices are not
  triangles of its points, is left out, and the other meshes of the element stay.
- Ports are left out when the record has no digest of them, as in files of
  ifcx-param 0.4.0, when they do not match it, or when one of them is not valid.
- A property without a definition has the IFC type of its JSON value, so a number
  is an `IfcReal`.
- A string that is too long for its IFC attribute, two values of one property name
  and a value with a dimension that IFC has no measure for drop the entity that has
  them, and no other but what depends on it.
- A type that pins no definition is not written, and its occurrences are written
  without a type.
- A mesh without a bake is part of the `Body`, unless its name is that of another
  representation: `Clearance.service` is a clearance, and a `Void` is reported.

The promise rejects when the file has no `IfcProject`, when IFC does not allow the
nesting of its spatial nodes, when a spatial node is mirrored or scaled, and when two
nodes have one GlobalId: a path that is a GlobalId is kept, and can be that of a UUID path.

`readExportScene(layers)` in `@ifc-lite/ifcx` also exposes typed values, catalogue
entries, ports, classifications and materials. Siblings follow child names in
Unicode code point order. Use the list order in place of `order` and
`catalog.articleNumber` in place of `tag`.

Colours, georeferencing, openings and connections between ports are not written
yet, and are reported. Unlike
`exportIfcxToStep`, the output does not embed the IFCX document.
On the command line, `ifc-lite convert --ifcx-mode products` runs this export.

#### Evaluated solids

To evaluate the definitions, pass an evaluator to `exportParametricIfcx` or add
`--ifcx-geometry solids` to `ifc-lite convert --ifcx-mode products`. In the example
below, `param` is the initialized `ifcx-param` module.

```typescript
import { exportParametricIfcx } from '@ifc-lite/create';
import { ifcxParamEvaluator, type IfcxFile, type IfcxParamModule } from '@ifc-lite/ifcx';

async function exportSolids(layer: IfcxFile, param: IfcxParamModule) {
  return exportParametricIfcx([layer], {
    schema: 'IFC4',
    evaluator: ifcxParamEvaluator(param),
  });
}
```

Blocks and extrusions become `IfcExtrudedAreaSolid` entities and revolutions become
`IfcRevolvedAreaSolid` entities. Circular profiles retain their arcs. All parts of
one representation must support swept solids. A boolean operation with multiple
operands or a supplied mesh keeps that representation tessellated.

The evaluator reads the embedded definitions, packages and meshes that the instance
references. A `storedGeometry` notice identifies each evaluation failure or
representation that keeps its triangles. If the evaluated `sourceHash` differs
from the stored record, the writer omits the occurrence and reports it.

## OpenUSD (.usda) Export

Export a model as a real **OpenUSD ASCII** (`.usda`) stage — distinct from IFCX, which is
USD-*flavored JSON*. The stage is Z-up (`upAxis = "Z"`, `metersPerUnit = 1`) and mirrors the
IFC spatial hierarchy as `Xform` prims, with `UsdGeomMesh` geometry, `UsdPreviewSurface`
materials, and IFC metadata (`ifc:class`, `ifc:GlobalId`, property/quantity sets) as custom
attributes. It opens in usdview, Blender, and Omniverse.

USD materials preserve authored metallic and roughness for both baked meshes
and mapped occurrences. Occurrences can share a geometry prototype while
binding different materials, even when their colours match.

```bash
# whole-model export (entity filters do not apply to USD)
ifc-lite export model.ifc --format usd --out model.usda
```

One-call from the Rust-backed processor: `GeometryProcessor.exportUsd(bytes)` returns the
`.usda` bytes (`null` before `init()`). The MCP tool is `export_usd` (`{ model_id?, file_path }`).
A model with no render geometry has nothing to put on the stage, so the export fails with
`NO_RENDER_GEOMETRY` (match it with `isNoRenderGeometryError`), as GLB and OBJ export do.
Geometry that lives outside the spatial tree (opening elements, type-product meshes) is placed
under a synthetic `Unassigned` prim rather than dropped, and each mesh carries its placement as a
`double3 xformOp:translate` so georeferenced models keep full precision. The layer's
`customLayerData` records the `generator` and a deterministic `sourceFingerprint` of the input
bytes (a lineage anchor), and opening/space elements are tagged `purpose = "guide"` so they don't
occlude the default render. Repeated mapped geometry (façade panels, MEP fittings, racks) is
authored once as a referenced `class Mesh` prototype under `/World/Prototypes` and each occurrence
references it with a per-occurrence transform — a file-size win that keeps every occurrence a
distinct, queryable prim.

## USDZ Export (Phone Viewing)

Export a model as an uncompressed, 64-byte-aligned **USDZ** (`.usdz`) package ready for
phone viewing: Y-up (`upAxis = "Y"`), mobile AR length units (`metersPerUnit = 0.01` in
centimetres by default, or `1` in metres), origin centering for georeferenced models, and
embedded PNG/JPEG surface textures (`UsdUVTexture` + `UsdPrimvarReader_float2` with OpenUSD
bottom-left UV coordinates). Untextured IFC models reuse the Rust OpenUSD stage directly
(preserving the spatial hierarchy and instancing prototypes); textured `.ifc`/`.ifczip`
models export through the textured mesh pipeline, embedding decoded
`IfcBlobTexture`/`IfcPixelTexture` images as PNG and sibling `IfcImageTexture` assets
verbatim without spatial instancing.

```bash
# Phone-ready USDZ (Y-up, centimetres, uncompressed 64-byte-aligned archive)
ifc-lite export model.ifc --format usdz --out model.usdz
ifc-lite export model.ifczip --format usdz --units meters --out model-m.usdz
```

```typescript
import { exportUsdzFromIfc, readUsdzArchive } from '@ifc-lite/export';

const usdz = await exportUsdzFromIfc(bytes, {
  units: 'centimeters', // 'centimeters' (0.01) | 'meters' (1)
  upAxis: 'Y',          // 'Y' | 'Z'
  centerAtOrigin: true,
});
await saveFile('model.usdz', usdz.bytes);

// Verify archive alignment and referenced texture assets
const { report } = readUsdzArchive(usdz.bytes);
console.log(report.valid, report.upAxis, report.metersPerUnit);
```

Also available via the SDK (`bim.export.usdz(options)`), MCP (`export_usdz`), and the viewer's
USD export dialog (`USDA` / `USDZ` selector). For UV-mapped meshes, a missing texture image stops
the export with an error that names the file (meshes without UV coordinates export with a solid
colour and record a warning in `result.warnings`; inspect export warnings after export). Put the
IFC file and its images into one `.ifczip` to include them.

## Radiance Daylight Simulation Export

Export an IFC model for daylight simulation as a complete set of **Radiance** files:

- `materials.rad` — linear-light RGB reflectance (`plastic`, `metal`), transmittance (`trans`),
  and glazing (`glass` with transmittance-to-transmissivity conversion) from IFC surface styles
  and optical properties.
- `geometry.rad` and `glazing.rad` — Z-up metric `polygon` geometry with glazing separated for
  daylight workflows (`IfcSpace`, opening volumes, `IfcVirtualElement`, `IfcAnnotation`, and
  `IfcGrid` excluded from solid geometry). Simple closed planar window panes and stacked or
  coplanar multi-pane glazing units within one element are simplified to single mid-plane `glass`
  surfaces when 2D triangle-clipping coverage (within 0.1 mm edge tolerance) confirms the kept
  part covers the removed part — preserving cutouts, rotated skylights, diagonal panes, and bent
  bay legs; non-planar closed glazing solids split transmittance (`sqrt(T)`), and when sampled
  normal rays detect overlapping glazing layers across surviving parts (or self-overlapping open
  glazing parts), all parts are kept and a warning is emitted.
  Georeferenced models are exported in the engine's shifted local coordinates (near the origin)
  rather than large map coordinates, and image textures are not exported (each surface uses its
  uniform material reflectance or transmittance).
- `sky.rad` — CIE clear, CIE overcast, or uniform sky, with a `solar` source for the clear
  sky when the sun is above the horizon, computed from site latitude/longitude (`IfcSite` or explicit
  coordinates), site elevation (`IfcSite.RefElevation` when using the model's site, or `0` when
  explicit coordinates are supplied without `elevation`), timestamp (`Date` or ISO-8601 string with
  explicit `Z` or `±HH:MM` timezone), and True North offset.
- `grids/<space>.pts` — per-`IfcSpace` workplane sensor grids (`px py pz nx ny nz`) sampled
  across all floor faces (including split-level floors) at configurable workplane height, spacing,
  and wall offset.
- `scene.rif` — Radiance control file tying the scene together.

For directory output, choose a **new or empty directory**. The CLI refuses a nonempty
directory, including one from a previous export, to preserve existing files and avoid
mixing old sensor grids with the new scene.

```bash
# Write Radiance files to a directory or a single .zip bundle
ifc-lite export model.ifc --format radiance --latitude 47.3769 --longitude 8.5417 --date 2026-06-21T12:00:00Z --out ./daylight-scene
ifc-lite export model.ifc --format radiance --sky cie-overcast --grid-spacing 0.5 --out daylight.zip
ifc-lite export model.ifc --format radiance --sky uniform --horizontal-illuminance 10000 --out uniform.zip
```

```typescript
import { exportRadianceFromIfc, packRadianceBundle, parseRadianceBundle } from '@ifc-lite/export';

const rad = await exportRadianceFromIfc(bytes, {
  latitude: 47.3769,
  longitude: 8.5417,
  date: '2026-06-21T12:00:00Z',
  skyType: 'cie-clear',
  turbidity: 3,
  workplaneHeight: 0.8,
  gridSpacing: 0.5,
  wallOffset: 0.5,
});

const zip = packRadianceBundle(rad);
await saveFile('daylight.zip', zip);
const reopened = parseRadianceBundle(zip);
console.log(reopened.materials.length, Object.keys(reopened.grids).length);
```

Each sky takes its brightness from a different input:

| Sky | Brightness comes from | Extra option |
|---|---|---|
| `cie-clear` (default) | Sun altitude and turbidity, with a direct sun | `turbidity`: Linke turbidity (original Kasten scale), 1.5 to 8.5, default 3 (typical for Europe) |
| `cie-overcast` | Sun altitude, no direct sun | none |
| `uniform` | The illuminance you supply, no direct sun | `horizontalIlluminance`: lux on an unobstructed horizontal plane, required |

An option that the chosen sky does not use is refused. The CIE intermediate sky is not supported.
For `cie-clear`, `turbidity` uses the original Kasten Linke turbidity scale (default 3, accepted
range 1.5–8.5). Solar altitudes outside 2°–75° or turbidity values outside 2.01–5.56 add a warning
noting that zenith or direct-beam radiance is clamped or extrapolated.

Photometric values are converted to Radiance radiance using the 179 lm/W luminous efficacy
convention. Multiply simulated irradiance by 179 to obtain illuminance in lux; Radiance tools such
as `falsecolor` apply the same factor by default.

!!! note
    The sky values represent daylight (photometric lux scaled by 179 lm/W). Although Radiance reports
    them in W/m², do not use them for solar heat gain. The generated bundles have not yet been run
    through an installed `oconv`/`rtrace` Radiance toolchain in CI.

The ground reflects 20 % of the daylight by default. Set `groundReflectance` for another ground, for
example snow. Visible light transmittance (VLT) properties are read from occurrence property sets
first and then inherited type property sets (e.g. `IfcWindowType`). Opaque-only `IfcPlate`
elements with an explicit VLT are exported as glazing; opaque-only `IfcDoor` elements with a VLT
remain opaque and emit a warning; opaque-only `IfcWindow` and `IfcCurtainWall` elements without any
transparent sibling sub-mesh fall back to `defaultGlazingTransmittance` (default 0.65) with a
warning noting that total transmission is approximate because frames could not be separated.

Also available via the SDK (`bim.export.radiance(options)`), MCP (`export_radiance`), and the
viewer's Energy & Daylight export dialog, which always writes the clear sky with the default
turbidity.

The viewer dialog shows the date and place it writes. The date and time come from the sun study. The
place comes from the sun study for the model the study uses, and from its own `IfcSite` for any other
model. A model without coordinates gets the default place, Zurich, and the dialog says so. After the
export, the dialog lists any warnings, for example a sun below the horizon.

## LandXML (terrain) Export

An authored IFC terrain triangulation can be exported as a LandXML 1.2 TIN surface. In the
viewer, select the terrain of one model and choose **LandXML (terrain)** in the export menu or
the command palette. The selection is checked with the real exporter first. The dialog then
offers the units, the decimal places and a name per surface, and the file downloads as
`<model>_terrain.xml`.

From code, pass the express ids of the selected `IfcGeographicElement` or `IfcSite` products:

```typescript
import { terrainRefusalReason } from '@ifc-lite/geometry';

const terrainIds = new Uint32Array([1234]); // express ids, one <Surface> each
try {
  await gp.ensureExtras();
  // Every option is optional: metres, 6 decimals and the IFC names by default.
  const terrain = gp.exportLandXmlTerrain(bytes, terrainIds, {
    linearUnit: 'usSurveyFoot', // or 'metre' | 'internationalFoot'
    decimals: 3,
    surfaceNames: { 1234: 'Existing ground' },
  }); // null before init()
  if (terrain) {
    await saveFile('model_terrain.xml', terrain.xml);
    console.log(terrain.crsName, terrain.surfaces.map((s) => `${s.name}: ${s.faces} faces`));
  }
} catch (error) {
  const reason = terrainRefusalReason(error); // null for anything but a refusal
  if (reason === null) throw error;
  console.warn(`Terrain not exported: ${reason}`);
}
```

Each product's `IfcTriangulatedFaceSet` is copied as authored, never re-triangulated. Its
vertices go through the product placement and the `IfcMapConversion` of the representation's
context, and are written as northing, easting, elevation in the chosen unit (US survey feet write
heights in international feet; both units are declared). The header `date` and `time` are the
export time in UTC; pass `now` in the options to fix them. Missing or ambiguous
georeferencing refuses the export with a `TERRAIN_REFUSED:` error instead of guessing a CRS, unit
or scale. Terrains whose `IfcProjectedCRS` declarations differ (for example in
`MapZone`) are refused rather than merged under one `CoordinateSystem`; export them separately.
The mapping table and the full list of refusals are in the
[LandXML guide](landxml.md#ifc-terrain-landxml). The map conversion is interpreted the same way
as in [map units](#map-units-for-interoperability) and
[map rotation and scale](#map-rotation-and-scale-for-interoperability).

## CityJSON Export

A model's buildings can be exported as [CityJSON 2.0](https://www.cityjson.org/specs/2.0.1/),
the JSON encoding of the OGC CityGML 3.0 data model that city-model tools read (3DBAG serves
it; cjio and the QGIS CityJSON loader open it). CityJSONSeq (`.city.jsonl`, one `CityJSONFeature` per
building) is written with `sequence`.

```bash
ifc-lite export model.ifc --format cityjson --out model.city.json
ifc-lite export model.ifc --format cityjsonseq --out model.city.jsonl
# buildings only (LoD0 + LoD1), 1 cm grid
ifc-lite export model.ifc --format cityjson --blocks-only --scale 0.01 --out blocks.city.json
```

```typescript
import { exportCityJson, cityJsonRefusalReason } from '@ifc-lite/geometry';

try {
  // Loads the separate export wasm (`@ifc-lite/wasm/rhino`) on first use.
  const city = await exportCityJson(bytes, { scale: 0.001, elementGeometry: true });
  await saveFile('model.city.json', city.text);
  console.log(city.referenceSystem ?? 'local coordinates', city.warnings);
} catch (error) {
  const reason = cityJsonRefusalReason(error); // null for anything but a refusal
  if (reason === null) throw error;
  console.warn(`Not exported: ${reason}`); // e.g. the model has no IfcBuilding
}
```

The writer is not part of the default geometry engine that every viewer load downloads: it ships
in the separate export payload (`@ifc-lite/wasm/rhino`, shared with the Rhino `.3dm` scene builder),
which `exportCityJson` fetches the first time it runs. In the viewer, the **CityJSON** export command opens a dialog that writes CityJSON or CityJSONSeq for one loaded STEP-based IFC model. This session's georeferencing edits are written in when the model can take them (IFC4 or IFC4X3 with its source bytes still loaded). For an IFC2X3 model, or when the exporter refuses an edit such as a partial position, the export uses the file's own georeferencing and lists a warning. A model without georeferencing is written in its local coordinates, and the dialog says so.

**Size limit.** The whole document is built in memory (every vertex, City Object and the JSON text),
and CityJSONSeq is assembled the same way before it is returned, not streamed feature by feature. A
very large model, on the order of 10 million triangles of element geometry, will not export within
the memory a browser or a default Node heap gives; `--blocks-only` (LoD0/LoD1 only) is far smaller.

### Mapping

| IFC | CityJSON City Object | Geometry |
|-----|----------------------|----------|
| `IfcBuilding` | `Building` | LoD0 footprint (`MultiSurface`), LoD1 block (`Solid`) |
| `IfcBuilding` decomposing another `IfcBuilding` | `BuildingPart` (parent: that building) | LoD0, LoD1 |
| `IfcBuildingStorey` | `BuildingStorey` (parent: building) | none |
| `IfcSpace` | `BuildingRoom` (parent: building) | LoD3 IFC body (`MultiSurface`) |
| `IfcBuildingElement` / `IfcBuiltElement` subtypes (walls, slabs, roofs, beams, columns, doors, windows, stairs, coverings, curtain walls, …), `IfcElementAssembly`, `IfcElementComponent` | `BuildingConstructiveElement` | LoD3 IFC body |
| `IfcDistributionElement` subtypes, `IfcRailing`, `IfcShadingDevice`, `IfcChimney`, `IfcTransportElement`, `IfcBuildingElementProxy`, other `IfcElement` | `BuildingInstallation` | LoD3 IFC body |
| `IfcFurnishingElement` subtypes | `BuildingFurniture` | LoD3 IFC body |
| `IfcOpeningElement` and other `IfcFeatureElement`, `IfcVirtualElement` | not written (they cut or annotate, they are not building parts) | |
| elements outside every `IfcBuilding` (site elements) | not written; a warning counts them | |

CityJSON 2.0 lets an installation, constructive element, piece of furniture or storey have only a
`Building`, `BuildingPart` or `BuildingRoom` as parent, so elements hang off their building (or the
room that contains them), not off their storey, and IFC decomposition below an element (stair
flights, curtain-wall panels) is flattened to the element's parent. Storey membership is kept as
the `ifcBuildingStorey` attribute (the storey's City Object id).

City Object ids are the IFC `GlobalId` (`ifc-<express id>` when it is missing or not unique).
Attributes: `GlobalId`, `Name`, `Description`, `ObjectType`, `LongName`, `PredefinedType` and the
storey `Elevation` under their EXPRESS names; `ifcClass`; `ifcPropertySets` (every set of a
building, the `Pset_*Common` set of rooms and elements; two sets of the same name on one object are
merged, the first value in model order wins a conflicting property and a warning names it); CityGML's `measuredHeight` (the LoD1 block
height) and `yearOfConstruction` (`Pset_BuildingCommon.YearOfConstruction`). A Swiss federal building
identifier `EGID` in any property set of the building, and a parcel identifier `EGRID` in the
building's or its site's, are surfaced as top-level `EGID` / `EGRID` attributes.

**Units.** Every length the exporter writes is in the output unit: the unit of the output CRS (see
[Georeferencing](#georeferencing)), or metres for local output. That covers the vertices,
`transform.scale`, `measuredHeight` and the storey `Elevation` alike, which go through the same unit
conversion, map scale and IFC4X3 `FactorZ`. Values inside `ifcPropertySets` are copied as authored,
in the IFC project's units (a `Width` of `3000` in a millimetre project stays `3000`); they are not
converted.

### Levels of detail

- **LoD0**: the footprint, at the lowest point of the building's constructive elements and
  installations. It is the exact outline of their vertical projection (the union of every element's
  projected triangles, the same i_overlay path the plan drawings use), so it follows overhangs: the
  maximal horizontal extent, which CityGML 3.0 allows as LoD0 (footprint or roof-edge
  representation). No generalisation beyond dropping vertices within half a grid step of a line. An
  element with more than 50,000 projected triangles is outlined by its convex hull, with a warning.
  A ring that touches itself at a vertex is split there into valid rings (two lobes meeting at a
  point become two polygons); a ring that still cannot be written (an island inside a hole) is left
  out of LoD0 and LoD1 with a warning.
- **LoD1**: that outline extruded from the lowest to the highest point of the same elements, one
  flat roof: the CityGML block model. A closed, outward-oriented `Solid` when the outline is one
  polygon (holes become inner walls), a `MultiSurface` of the same faces when the building has
  several disjoint parts. Its faces carry `GroundSurface`, `RoofSurface` and `WallSurface` semantics,
  which the construction makes unambiguous.
- **LoD3**: rooms and elements carry their IFC body tessellated by the ifc-lite geometry pipeline
  (openings cut), as triangles. It is design geometry, not generalised, so it claims CityGML 3.0's most
  detailed LoD. No `Solid` is claimed for it. CityJSON 2.0 does not list
  `BuildingConstructiveElement` among the City Object types that may carry semantic surfaces, so
  none are written on it and the element class travels in `ifcClass` instead.

The older `generateLod0` / `generateLod1` helpers are not used: their LOD0 is a per-element
bounding box (a 0.2 m cube where the element has no `IfcBoundingBox` representation), not a
footprint.

### Georeferencing

When the model has exactly one `IfcMapConversion` (or `IfcMapConversionScaled`) for its 3D `Model`
context, to an `IfcProjectedCRS` that states one EPSG code (see [below](#reading-the-epsg-code)), every
vertex is taken through the full conversion: eastings, northings, orthogonal height, rotation, scale
and the IFC4X3 per-axis factors, by the same code as the [LandXML terrain export](#landxml-terrain-export)
and the same rules as [map units](#map-units-for-interoperability). Coordinates are written in metres
for a metric map unit (in the map unit itself, with a warning, otherwise) and
`metadata.referenceSystem` is `https://www.opengis.net/def/crs/EPSG/0/<code>`. A compound code
(`EPSG:2056+5728`, or a compound OGC URN whose first part is EPSG) writes its horizontal code with a warning.
A compound OGC URN gives its first, horizontal component: `urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728`
is EPSG:2056. Earlier versions wrote the last, vertical component (EPSG:5728) as the map CRS. A
compound URN whose horizontal component is not EPSG, such as
`urn:ogc:def:crs,crs:IGNF::LAMB93,crs:EPSG::5720`, states no code, and the warning says so; earlier
versions claimed the vertical EPSG:5720.

#### Reading the EPSG code

CityJSON and the GeoParquet footprints read the code with one resolver. Each of these states a
code:

| Where | Example |
|---|---|
| `Name` as an EPSG identifier | `EPSG:2056`, `epsg:2056`, `EPSG 2056`, `EPSG::2056`, `urn:ogc:def:crs:EPSG::2056`, `https://www.opengis.net/def/crs/EPSG/0/2056` |
| `Name` as a bare number, when `MapProjection` is `EPSG` or `Description` starts with the word `EPSG` | `Name '2056'`, `MapProjection 'EPSG'` |
| `MapProjection 'EPSG'` with the code in `MapZone` (Bentley OpenRoads) | `Name 'NC83'`, `MapProjection 'EPSG'`, `MapZone '32119'` |
| `Description` or `MapZone` that is only an EPSG identifier | `Description 'EPSG:2056'` |
| `MapProjection 'UTM'`, a `MapZone` with its hemisphere (`N`, `north` or `south`; a lone `S` is also a northern latitude band, so it is not read), and a `GeodeticDatum` of WGS 84, ETRS89 or NAD83 | `UTM`, `32N`, `ETRS89` is EPSG:25832 |
| `Name` that is an EPSG CRS name: `<WGS 84, ETRS89 or NAD83> / UTM zone <n><N or S>`, or one of a short list of others (`CH1903+ / LV95`, `LV95`, `CH1903 / LV03`, `Amersfoort / RD New`, `OSGB36 / British National Grid`, `NAD83 / North Carolina`, `WGS 84 / Pseudo-Mercator`, `NZGD2000 / New Zealand Transverse Mercator 2000`) | `ETRS89 / UTM zone 32N` |
| The top-level `ID` or `AUTHORITY` of an IFC4X3 `IfcWellKnownText` projected CRS | `PROJCRS[…,ID["EPSG",2056]]` |

The `IfcProjectedCRS` must still have a `Name`, whichever place states the code. An IFC4X3 CRS defined
only by an `IfcWellKnownText` leaves CityJSON and the GeoParquet footprints in local coordinates.

A code spelled in `Name` (an EPSG identifier, URN or URL) wins: if another place states a
different one, for example `Name 'EPSG:2056'` with `MapProjection 'EPSG'` and `MapZone '21781'`,
EPSG:2056 is claimed, and a warning names the other code and where it was read. Without one, every
place that states a code must state the same one; if two disagree, for example `MapProjection
'EPSG'` with `MapZone '2056'` and an `IfcWellKnownText` saying 21781, no CRS is claimed and the
warning names both. A label that is
none of the above, such as `NC83` on its own, is not looked up, and a UTM zone with no hemisphere,
a latitude band (`32U`) or another datum (`NAD83(2011)`) states nothing. When the code is not
spelled out in `Name`, a warning says where it was read. A
`Description` or `MapZone` counts only when its whole value is an identifier; a remark such as
`Converted from urn:ogc:def:crs:EPSG::21781` is not a claim.

The [LandXML terrain export](#landxml-terrain-export) does not use this resolver: it writes
`epsgCode` only when the `Name` is exactly `EPSG:<n>`. Importing LandXML names the IFC CRS
`EPSG:<epsgCode>`, so a code read from anywhere else would rename a CRS such as `CH1903+ / LV95` on a
LandXML round trip.

Without a resolvable conversion (none, several, a CRS that states no EPSG code or conflicting ones, a unit that
cannot be converted exactly) the model is written in local IFC world coordinates in metres, Z up,
without a reference system, and `warnings` says why. A CRS is never guessed, and neither is a
missing `Scale`: the most common authoring error, a millimetre project with a metre map unit and no
`IfcMapConversion.Scale`, stays local, and the warning names both units and the value to set
(`Scale` 0.001 for that case).

### Vertices

Vertices are integers on the `scale` grid (default `0.001`: millimetres) with
`transform.translate` at the grid minimum, deduplicated on the grid; vertices left unused by a ring
that collapses on the grid are dropped. A model with no `IfcBuilding` in its spatial structure is
refused (`CITYJSON_REFUSED:`) rather than written as an empty city model. Output validates against
the official CityJSON 2.0.2 schemas (`packages/cli/src/commands/export-cityjson.test.ts`).

## Rhino (.3dm) Export

A model exports as a Rhino `.3dm` file with IFC layers, blocks for repeated
geometry, materials and IFC attributes/properties as user text. In the viewer
use the **Rhino (.3dm)** export command; on the CLI use `--format 3dm` (see the
[Rhino export options](cli.md#rhino-export-options)). From code, build the
scene in Rust, then write the file with `@ifc-lite/rhino3dm`:

```typescript
import { exportRhinoScene } from '@ifc-lite/geometry';
import { writeRhino3dm } from '@ifc-lite/rhino3dm';

// Options default to RHINO_SCENE_DEFAULTS (source units, local coordinates,
// spatial-class layers, blocks on, all properties, spaces included).
const scene = await exportRhinoScene(bytes, { units: 'meters', layerScheme: 'class' });
const { bytes: file3dm, warnings, objectCount } = await writeRhino3dm(scene, { version: 8 });
if (objectCount > 0) await saveFile('model.3dm', file3dm);
console.warn(warnings);
```

`exportRhinoScene` loads the separate export payload (`@ifc-lite/wasm/rhino`)
on first use and rejects with `NO_RENDER_GEOMETRY` when there is nothing to
draw. `writeRhino3dm` writes version 8 by default, or 7. The viewer opens the
result again as described in [Rhino .3dm](rhino-3dm.md).

## Other Formats via GeometryProcessor

The Rust exporter crate backs several more one-call formats on `GeometryProcessor`:

| Method | Output |
|--------|--------|
| `exportUsd(bytes)` | OpenUSD ASCII (`.usda`) stage of the whole model |
| `exportObj(bytes, includeNormals?, hidden?, isolated?)` | Wavefront OBJ of the render geometry |
| `exportKmzFromMeshes(meshes, latitude, longitude, altitude, xAxisAbscissa?, xAxisOrdinate?, name?, altitudeMode?)` | Google Earth KMZ with a supported COLLADA `model.dae`; preserves each mesh origin and accepts IFC map-conversion grid-north components |
| `exportJson(bytes, pretty?, includeProperties?, includeQuantities?)` | Plain JSON entity dump |
| `exportStep(bytes, schema?, included?, mutationsJson?)` | STEP/IFC re-export (Rust path) |
| `exportStepWithWarnings(bytes, schema?, included?, mutationsJson?)` | The same, returned as `{ content, warnings }` |
| `exportHbjson(bytes, name)` | Honeybee HBJSON energy/daylight model built from the `IfcSpace` volumes |
| `exportDfjson(bytes, name)` | Dragonfly DFJSON energy model (extruded `Room2D` plates) built from the `IfcSpace` volumes |
| `exportMerged(buffers, schema?)` | Merge several IFC byte buffers into one STEP file (Rust path) |

Each returns a `Uint8Array` (UTF-8 for the text formats; decode with `TextDecoder`
when you need a string), except `exportDfjson`, which returns a string. Methods
return `null` if the processor is not initialized.

## GLB Import

Load existing GLB files for viewing alongside IFC models:

```typescript
import { parseGLBToMeshData } from '@ifc-lite/export';

const glbBuffer = await fetch('model.glb').then(r => r.arrayBuffer());
const meshes = parseGLBToMeshData(new Uint8Array(glbBuffer)); // MeshData[]

// Add imported meshes to the renderer
renderer.addMeshes(meshes);
```

## Custom Export

Create custom export formats:

```typescript
import {
  extractEntityAttributesOnDemand,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
} from '@ifc-lite/parser';

// Shape of the format you are exporting to
interface CustomFormat {
  metadata: { schema: string; timestamp: string };
  elements: Array<Record<string, unknown>>;
}

// Define custom exporter
class CustomExporter {
  export(store: IfcDataStore): CustomFormat {
    const output: CustomFormat = {
      metadata: {
        schema: store.schemaVersion,
        timestamp: new Date().toISOString()
      },
      elements: []
    };

    // Get all wall expressIds
    const wallIds = store.entityIndex.byType.get('IFCWALL') ?? [];

    for (const expressId of wallIds) {
      const entityRef = store.entityIndex.byId.get(expressId);
      if (entityRef) {
        // EntityRef has no name; resolve it from the store on demand.
        output.elements.push({
          id: expressId,
          name: extractEntityAttributesOnDemand(store, expressId).name,
          properties: extractPropertiesOnDemand(store, expressId),
          quantities: extractQuantitiesOnDemand(store, expressId)
        });
      }
    }

    return output;
  }
}

// Use custom exporter
const exporter = new CustomExporter();
const custom = exporter.export(store);
```

## Filtered Export

Export only specific entities:

The Rust exporters take an express-id **isolation set** (`isolated`) and write only
those elements. `undefined` means no filter. An empty set writes nothing. Build it
from a query and pass it through:

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';
import { IfcQuery } from '@ifc-lite/query';

// Filter entities with query
const query = new IfcQuery(store); // store from parseColumnar()
const externalWalls = query
  .walls()
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .execute();

const isolated = new Uint32Array(externalWalls.map((w) => w.expressId));

const gp = new GeometryProcessor();
await gp.init();
await gp.ensureExtras();

// GLB of just the matched walls …
const glb = gp.exportGlb(bytes, true, new Uint32Array(), isolated, '');
// … the same `isolated` set also filters OBJ, STEP and JSON-LD:
const jsonld = gp.exportJsonld(bytes, '', true, false, true, isolated);
const step = gp.exportStep(bytes, '', isolated);
```

All four take `undefined` for "no isolation filter" and an empty
`Uint32Array` for "the filter is active and matched nothing" — the latter
exports nothing rather than everything. Pass `undefined`, not
`new Uint32Array()`, when you do not want to filter.

## Saving Edits Through the Rust Writer

`StepExporter` needs the whole file as one buffer in the JS heap, which fails
past V8's ArrayBuffer ceiling (~2 GB). `exportStep` takes the session's edits
as the mutation log `MutablePropertyView.exportMutations()` returns and writes
them natively, streaming every record the log does not touch:

```typescript
// `view` is the session's MutablePropertyView, `bytes` the source file.
await gp.ensureExtras();
const saved = gp.exportStep(bytes, '', undefined, view.exportMutations());
```

`exportStepWithWarnings` takes the same arguments and also returns the warnings,
for example that `2.5` was written as `3` because the property holds whole
numbers only:

```typescript
const saved = gp.exportStepWithWarnings(bytes, '', undefined, view.exportMutations());
for (const warning of saved?.warnings ?? []) console.warn(warning);
```

Both mutation-log writers keep the source records in file order. When one
`IfcRelDefinesByProperties` attaches several sets, editing a set on one object
leaves the other objects on the original relation. The edited object keeps
its unaffected sets through a relation beside the original. In IFC4 and IFC4X3,
the writers use `IFCPROPERTYSETDEFINITIONSET` for multiple sets on a relation
they create, edit or split. Filtering out a deleted set alone can leave a bare
list in its original form. For IFC2X3 output the Rust mutation-log writer
combines the owners of each affected set on a single relation.

The shared fixture `rust/export/tests/fixtures/step_log_parity_vectors.json`
compares the output with `new StepExporter(store, view).export(...)` byte for
byte, allowing for generated GlobalIds. The Rust writer derives these IDs
deterministically. The log applies property and quantity edits (create, update, delete, whole-set
deletion), root-attribute and positional edits, retypes, entity deletion (with
the same reference cleanup: list slots narrowed, relationships withheld) and
created entities, whose payloads travel in the log's `newEntities` member
(`view.getNewEntities()`), since a `CREATE_ENTITY` record carries only the id:

```typescript
const log = { ...JSON.parse(view.exportMutations()), newEntities: view.getNewEntities() };
const savedWithCreations = gp.exportStep(bytes, '', undefined, JSON.stringify(log));
```

Units differ as well: the Rust writer resolves only the project's length units by
IFC name (`METRE`) and writes an edited quantity without its unit (#14673).

Georeferencing edits travel in `georefMutations` (the `StepExportOptions`
shape). The Rust writer follows the same [target and scale factor rules](#editing-the-coordinate-reference-system-in-step)
as `StepExporter`. Both refuse these edits for IFC2X3 output. An IFC2X3
model's georeferencing is its `ePSet_MapConversion` /
`ePSet_ProjectedCRS` property sets, which are ordinary property edits.

A log the TypeScript replay would throw on (an invalid class name in a retype)
is refused with an error rather than exported, and so is a log it would save
WITHOUT an edit: a mutation `type` the writer does not recognise, an attribute
edit whose value is `null` (clear an attribute with `''`), or a `CREATE_ENTITY`
whose payload is missing from `newEntities`. A log does not combine with an
isolation set. Native hosts merging several models pass one log per model to
`ifc_lite_export::export_merged_models_with_logs`, which bakes each edited model
the way `MergedExporter.exportAsync` does.

## Export Pipeline

Chain multiple exports:

```mermaid
flowchart LR
    Parse["Parse IFC"]
    Filter["Filter Entities"]
    Transform["Transform Data"]

    subgraph Exports["Parallel Exports"]
        E1["glTF"]
        E2["Parquet"]
        E3["CSV"]
    end

    Parse --> Filter --> Transform --> Exports
```

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';
import { ParquetExporter } from '@ifc-lite/export';

const gp = new GeometryProcessor();
await gp.init();
await gp.ensureExtras();

// There is no single pipeline class — compose the real exporters you need.
const glb = gp.exportGlb(bytes, true, new Uint32Array(), undefined, '');
const entitiesParquet = await new ParquetExporter(store).exportTable('entities');
const csv = gp.exportCsv(bytes, 'entities', ',', /* includeProperties */ true);

// Save all results
await saveFile('model.glb', glb);
await saveFile('entities.parquet', entitiesParquet);
await saveFile('entities.csv', csv);
```

## Next Steps

- [Query Guide](querying.md) - Filter data before export
- [API Reference](../api/typescript.md) - Complete API docs

STEP exports from an IFCXML archive keep the model entry’s directory but use an
`.ifc` suffix, so archive filenames agree with the serialized format.

### Cleaning up authored appearance resources

`planAuthoredResourceCleanup(dataStore, mutationView, candidateIds, protectedValues)` returns `{ entityIds, retainedImageUris }`: a deletion plan for explicitly owned, overlay-created appearance resource entities plus the effective image URLs that survive it. It follows the same effective positional and named reference overrides as STEP export. Source-backed resources, entities outside the candidate set, and live inverse style/texture bindings are retained. The URI set includes independent/source image entities that copy an authored URL, even after its original image entity is removed. Values and references use the existing STEP serializers, retype and attribute-override helpers, with positional overrides taking precedence as they do in the exported file. The optional `protectedValues` iterable carries entity references and saved attribute values needed by Undo/Redo; these references keep the corresponding resource graph alive.

The helper is pure: apply `entityIds` through an atomic mutation transaction, then release image bytes only after that transaction succeeds. Reconcile outside history publication and advance the model revision after deletion. It refuses oversized candidate/reference walks without returning a partial plan. This is authored-resource housekeeping, not a general imported-model cleanup pass. Non-candidate entities establish roots first; only reachable candidate payloads are read. Thus a large unreachable history-only UV array can be omitted without consuming the live-reference budget. A reached payload still receives the same depth, value, reference and byte checks. For serialization, callers can omit history protection and apply the resulting deletions to a detached atomic view without committing it; image packaging must preserve originals and include authored URLs from `retainedImageUris`, without releasing any live leases.

### Validating appearance dependencies before replay

`captureAppearanceDependencies(dataStore, mutationView, rootEntityIds)` returns a guard with `validate(currentMutationView)`. Capture the before/after views while preparing an appearance command, then validate the corresponding expected state before Undo/Redo changes IFC or GPU resources. The guard compares effective STEP records reached through geometry, placement and appearance references, including overlay-created chains and inverse `IfcStyledItem`/texture-map attachments. It uses the existing STEP writers and reference scanner, so positional overrides retain the same precedence as export. Unrelated property-set edits do not invalidate the command.

Validation is synchronous, bounded and conservative: a changed record, dependency set, or exceeded work/byte budget throws before replay. Formatting-equivalent rewrites may also require refreshing the command. Source data is assumed immutable within a model; replacement models require new guards. Capture once per command state, not during rendering. Viewer preview planning additionally needs a snapshot-time overlay checkpoint across its asynchronous export/worker interval; a replay dependency guard is not a replacement for that checkpoint.

The guard caps the source index at 200,000 entities before constructing its effective index, authored overlay entities at 100,000, traversed records at 100,000, references at two million and authored values at eight million. Exact UTF-8 accounting uses a fixed scratch buffer before allocating each encoded row. Its 192 MiB effective-row budget covers the planner's bounded 128 MiB source plus 64 MiB output, including higher-precision newly authored UVs. Immutable source records retain identity markers rather than duplicate large source strings in every history checkpoint. Material/type inheritance and material-definition representations are included; sharing a type or material does not pull peer products' geometry into the guard.

### Serializing an element subgraph for re-meshing

`serializeEntitySubgraph(dataStore, mutationView, { targets })` writes a small, standalone STEP file holding the target elements and what the mesher needs to rebuild them. That is each element's forward references, the project's units and representation contexts, and its openings and their fillings with the voiding and filling relationships. It also holds its `IfcRelAssociatesMaterial`, narrowed to the elements in the file. `remeshContextRoots(dataStore, mutationView, targets)` returns those extra roots on their own. Pass them back as `contextRoots` to add or drop context.

```typescript
import { serializeEntitySubgraph } from '@ifc-lite/export';

const sub = serializeEntitySubgraph(store, mutationView, { targets: new Set([wallId]) });
// sub.bytes: a complete STEP file; sub.ids: every express id it defines;
// sub.unreadable: ids whose effective record could not be written faithfully.
```

The cost follows the targets' own reference closure, not the model size, so it can run on every authoring commit. Queued edits and overlay-created entities are written by the same writers as `StepExporter`, and express ids are kept, overlay-allocated ones included. Styles are left out, so a caller meshing the buffer supplies the model's load-time style wire itself.

### IFCX texture portability

`Ifc5Exporter` preserves textured mesh fragments using the declared, versioned
`ifclite::appearance::v1` and `ifclite::image::v1` extension. Each fragment remains
an ordinary `usd::usdgeom::mesh` child of its original IFC owner. The extension
carries per-vertex UVs, sampler repeats, and shared top-down straight-alpha RGBA8
pixels. It does not change geometry, evaluate IFC materials, or generate UVs.

This is an IFClite extension, not an official OpenUSD material binding. The
[current buildingSMART USD schema](https://github.com/buildingSMART/ifcx.dev/blob/main/%40openusd.org/usd%40v1.ifcx)
defines mesh points and face indices but no texture binding. Readers that ignore
the extension retain standard geometry and fragment colors; they do not recover
textures. Native Rust IFCX export currently exports structural data without
geometry and is outside this mesh-transport path.

The synchronous exporter accepts decoded `MeshData.texture` pixels in headless
applications. Browser `textureBitmap` inputs are read through `OffscreenCanvas`;
unresolved images or invalid UVs raise an actionable error. Optional
`textureSources` maps exact `MeshTextureRef.url` values to `{ mimeType, bytes }`
for original PNG/JPEG assets. Originals are preserved without recompression,
separately from the decoded pixels needed for rendering; decoded IFCX originals
survive subsequent IFCX exports. The caller must supply available originals;
the exporter does not fetch external URLs. Images are deduplicated by content
and dimensions. The file budget is 512 MiB of unique pixel/resource bytes, with
16,384 pixels per dimension and 64 MiB per optional encoded original.

The current RGBA wire favors exact, wasm-free roundtrips over compressed file
size. It can make IFCX substantially larger than IFCZIP. Original source images
are archival alongside pixels, rather than a second mandatory decoder pipeline.

## Importing textured GLB captures

Use **Open** or **Add model** for an opaque textured GLB. Embedded base-colour
PNG/JPEG images and their UV seams now follow the same model load path for
primary and federated models. Original encoded images remain available to
capture authoring while the model is loaded. Node translation, rotation and
scale are applied once; UV texture transforms and repeat/clamp are preserved.

This capture slice supports albedo, not a complete glTF material renderer.
Unsupported texture alpha modes, transparent pixels, additional material maps,
compression, external resources, mirrored repeat and UV sets beyond
`TEXCOORD_0` stop import with a diagnostic rather than produce an untextured
success. Images use the existing inventory limits (32 MiB per encoded image,
8192 px maximum edge, 16 megapixels per image).

### Editing quantity sets of an element

An edited `IfcElementQuantity` of an element is written again, and each one replaces exactly one set of the file. It keeps that set's GlobalId (unless another element still uses the set), Description and MethodOfMeasurement. Quantities nobody edited stay the records of the file, with their unit, Description and Formula, and so do complex quantities with everything they hold. An edited quantity gets a new record.

When an element has two sets of one name, an edit goes into the first set that has the quantity, as the session shows it; the other set stays as it is. A quantity base of your own (`setQuantityExtractor`) should therefore return the `globalId` of each set. Without it the export cannot tell sets of one name apart: it writes all of them from the values alone, with new GlobalIds.

A set renamed in the session is written once, under its new name, with the edits made before and after the rename. A set that was deleted stays deleted when it is renamed.

### Editing quantity sets owned by a type

Default-history `MutablePropertyView.setQuantity` edits on an `IfcTypeObject` subtype save the replacement `IfcElementQuantity` in the type's `HasPropertySets`. A type is never placed in `IfcRelDefinesByProperties.RelatedObjects`. When another type shares the original definition, it retains that definition. Untouched physical quantity members retain their native IDs and attributes, including complex quantities; edited scalar members retain their source description, native unit reference and Formula when those fields were not edited. Unrelated property sets, including one with the same name as a quantity set, keep their ownership. Ordinary occurrence quantity edits continue to use `IfcRelDefinesByProperties`.

Type-owned quantity edits preserve an existing explicit native unit when no replacement or removal is requested. When the quantity changes to another kind and the edit names no unit, that unit is left out, the value reads in the project's unit, and `stats.warnings` says so.

A unit named for a type-owned scalar quantity, in a new or an existing set, is written as on an occurrence, or left out and reported in the same way. It still stops the export in one case: it is the unit the project had in the file, the session has given the project another one, and no record of the former unit is left that a quantity could reference. Adding the first scalar member to a native complex-only set is associated with that set through its source GlobalId, and its opaque members remain unchanged. Like every edited type-owned quantity set, the saved copy receives a fresh GlobalId, so look up the edited set on the type's `HasPropertySets` rather than by the source GlobalId. An edited native definition without a readable GlobalId is unavailable to the current reader and refuses export; an unchanged source definition is not made unreadable merely by lacking export identity.

### Export a section crop

In the viewer's IFC export dialog, enable **Export Visible Only** while sections
are enabled. **Trim geometry at sections** cuts crossing elements at all enabled
planes, including the six faces of a section box. Turn trimming off to keep
crossing elements whole. Elements entirely outside the combined crop are omitted
in either mode. Spatial containers retain their metadata without excluded bodies.
The option applies to STEP IFC exports with geometry, for both a
single model and a merged federation.
Export warnings about elements that the section cut away are left out; warnings
about the whole file stay. Some warnings are about a group of elements, such as
those with a unit that was not written. If the section cut away some of them, the
warning also says which are left: `The section kept 4 of these 6 elements: #51, #52, #53 and 1 more.`

The export works on a temporary copy after applying the selected edits and
visibility filters. Fully inside elements keep their original representations.
Trimmed products keep their exact IFC type, GlobalId, property sets, material and
classification associations, and spatial containment. Type identities remain;
unused representation-map templates are omitted from cropped files. Geometry is reconstructed
from the canonical mesher, including existing openings. Logical void and fill
relationships remain; superseded cutter representations are detached to avoid
applying baked opening cuts twice.
Opening records referenced by fills keep their identity and metadata; their
superseded cutter geometry is omitted after the host cut is baked.
Closed solids receive cut faces; source surface models remain surfaces. IFC2X3
uses faceted boundary representations rather than IFC4-only tessellations.
Palette fragments share the source solid's cut topology. Retained faces keep
their colours; new cut faces use the source representation item's first colour.
A failed geometry intersection refuses the export instead of handing over an
uncut product. Before classifying even a fully inside product, section export
requires a completed per-product processing receipt, readable body/placement
references, and no recorded item loss, input refusal, CSG diagnostic/fallback,
or degenerate-triangle drop. Model-wide diagnostics also refuse the operation:
shared geometry caches do not yet retain enough provenance to attribute every
loss to every affected product. A partially meshed product is never treated as
a complete body just because one of its items produced a mesh.

Trimming axis-based `IfcAlignment` geometry is unsupported: writing a replacement
Body cannot safely replace the authored Axis used by readers. A crossing Axis
fails explicitly; use whole-element mode to retain it. Fully inside alignments
remain unchanged and fully outside alignments can be excluded.

Trimming textured products is currently unsupported. If a textured product
needs replacement geometry, the operation reports an error and produces no
download; it never substitutes plain colour or uncut geometry. Fully inside
products and crossing products in whole-element mode retain their authored
texture and UV attachments. Entirely excluded textured products can be omitted.
These rules also cover source texture attachments whose image or UV data could
not be decoded. Schema conversion retains its existing conversion limitations.

Rust callers needing processing receipts can return a request-local
`ProductGeometryAudit` from `ProcessingSink::product_geometry_audit` when calling
`process`. `require_complete(product_id)` refuses missing receipts and recorded
loss/refusal/CSG diagnostics. This receipt is a diagnostic contract, not a source
integrity or shared-cache provenance proof; section export additionally checks
those conditions before accepting a crop.

Programs can crop an already exported, mutation-resolved STEP buffer with the
same Rust implementation. Planes are IFC world coordinates (Z-up), in metres;
the kept side satisfies `normal · world <= offset`:

```typescript
import { exportSectionedStep } from '@ifc-lite/export';

const bytes = new Uint8Array(await file.arrayBuffer());
const cropped = await exportSectionedStep(bytes, {
  planes: [
    { normal: [1, 0, 0], offset: 20 },
    { normal: [-1, 0, 0], offset: -10 },
  ],
  mode: 'trim', // 'whole' keeps crossing elements complete
});
console.log(cropped.trimmed, cropped.outside);
```

Crop each federation source before merging when sources use different project
length units. The viewer follows this order automatically. Section export needs
the built WASM runtime; it is deliberately opt-in and does not run during normal
model loading or ordinary IFC export.

Native export options expose `layer_slicing` (GLB: `with_layer_slicing(true)`); it defaults to false for GLB, OBJ, USD and BOS. Native callers can use `ProcessingRequest::layer_slicing(true)` directly.

## Reading `.xlsx` workbooks

`@ifc-lite/export` provides a bounded OOXML `.xlsx` reader (`readXlsxWorkbook`
and `selectXlsxHeaderRow`). The Flow nodes
read workbooks with their own `readXlsxTable`. It inflates only the selected worksheet, preserves cell
types, dates, shared and rich text, number formats, alignment indentation,
merged ranges, and sheet visibility state, and refuses files over the configured
limits with a structured `XlsxReadError`. A limit you pass must be a whole number
of 0 or more; `undefined` keeps the default.

The reader takes the files that spreadsheet programs write. No value it understands
is returned wrong or left out without a message: it either refuses the file with the
code `INVALID_XLSX` or adds a line to `warnings`.

| Part | Read | Refused | Read with a warning |
| --- | --- | --- | --- |
| Workbook | Transitional and Strict form, sheets in any order, hidden sheets; chart, dialog and macro sheets are skipped | A sheet, string or format file that is declared but missing, a sheet that points to another kind of file, two sheets with one name or one file | |
| XML | Any prefix, CDATA, comments; elements of other namespaces and `extLst` are skipped, and `mc:Fallback` is used | A part that is cut off or has tags that do not match, a document type, an unknown entity in a text the reader uses, a row, cell, value or format without the namespace of the file | |
| Rows and cells | Any order, missing references | A row or cell that is given twice, a reference to another row, two values in one cell, a value that does not match the cell type | Values and formulas hidden behind merged cells, merged ranges that overlap, errors, formulas without a result |
| Numbers and dates | Built-in formats, also the East Asian and Thai ones, sections and conditions of a format | A cell format the workbook does not define, a number whose format it does not define, an invalid number or date | Numbers no date can stand for, 29 February 1900, built-in formats whose meaning depends on the language |
| Text | Shared, rich and inline text, `_xHHHH_` escapes | A string number the workbook does not have | An escape in a cell that names no character |

It is no validator: XML that is broken in ways no program writes can still be read
when the table itself is not affected.

Reading is synchronous. A sheet near the limits can take a few seconds, so call the
reader in a worker when the files may be large and a page must stay responsive.

A number outside the dates of Excel (day 0 to 31 December 9999) in a cell with a
date format is read as a number, with a warning. A cell with a time-only format
gives the time as `value` and the stored number as `rawNumber`, because that
number can hold a date as well.

Cells and rows without content count against a limit of their own
(`maxEmptyCells`, 1,000,000 by default), so a sheet with large formatted blank
areas can still be read. A workbook can hold 1,000,000 shared strings
(`maxSharedStrings`). `escapeXlsxCellText` prepares text for a cell of a
workbook you write yourself: without it, a literal `_x0041_` is read back as `A`.
Some programs write such a text without that preparation, also in sheet names; the
format then says `A`, and the reader gives `A` without a warning.

```typescript
import { readXlsxWorkbook, selectXlsxHeaderRow } from '@ifc-lite/export';

// Reads the first visible sheet. Pass `sheet: 'Name'` for another one.
const workbook = readXlsxWorkbook(bytes, {
  visibleOnlyDefault: true,
  mergeMode: 'master-only',
});
console.log(workbook.sheets.map((sheet) => `${sheet.name} (${sheet.state})`));
const { headers, dataRows } = selectXlsxHeaderRow(workbook);
console.log(headers, dataRows.length);
```
