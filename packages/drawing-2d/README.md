# @ifc-lite/drawing-2d

2D architectural drawings from 3D IFC models. Generates floor plans and sections as vector SVG with cut lines, projection lines, hidden lines, material hatching, and architectural symbols (door swings, stair arrows, window frames). Optionally GPU-accelerated.

## Installation

```bash
npm install @ifc-lite/drawing-2d
```

## Floor plan

```typescript
import { generateFloorPlan, exportToSVG, PAPER_SIZES, COMMON_SCALES, type StoreyCut } from '@ifc-lite/drawing-2d';

// Cut 1.2 m above a storey floor (standard architectural plan height). The
// meshes sit in a shifted render frame; the frame moves the storey's Elevation
// into it (storeyCutElevation returns that render-frame Y as a number).
// storeyElevation is IfcBuildingStorey.Elevation in metres, measured from the
// building placement. Take it from the storey's Elevation attribute. If that is
// unset, resolve the storey's placement chain (PlacementRelTo) into the building
// frame, or stop with an error: an entry in spatialHierarchy.storeyElevations
// does not establish that frame, since its placement fallback reads only the
// storey's own location.
// Start from `meshes` and `coordinateInfo` returned by the geometry README example after a complete parse (here grouped as `geometryResult`).
const storeyElevation = 0.5;
// The parsed store does not carry the building placement. ASSUMPTION: the
// building sits at its site's origin, so its local Z is 0 m. For a building
// placed off it, set buildingZ to its local Z in metres: the Z of
// IfcBuilding.ObjectPlacement.RelativePlacement.Location, relative to the site
// placement, times store.lengthUnitScale.
const buildingZ = 0;
const cut: StoreyCut = {
  storeyElevation,
  cutHeight: 1.2,
  frame: { ...geometryResult.coordinateInfo, buildingOrigin: { z: buildingZ } },
};
const drawing = await generateFloorPlan(geometryResult.meshes, cut, {
  openingSymbols: true,
  includeHiddenLines: true,
  includeProjection: true,
});

const svg = exportToSVG(drawing, {
  paperSize: PAPER_SIZES.A3_LANDSCAPE,
  scale: COMMON_SCALES.find((s) => s.factor === 50), // 1:50
  showHatching: true,
  showHiddenLines: true,
});

document.body.innerHTML = svg;
```

## Section cut

`generateSection` cuts vertically along the X or Z axis (use `generateFloorPlan` for horizontal cuts).

```typescript
import { generateSection, exportToSVG } from '@ifc-lite/drawing-2d';

// Vertical section through plane x = 5
const drawing = await generateSection(meshes, 'x', 5, {
  includeHiddenLines: false,
  includeProjection: true,
});

const svg = exportToSVG(drawing);
```

For arbitrary sections (custom plane, projection depth, scale), use `Drawing2DGenerator` + `createSectionConfig` directly:

```typescript
import { Drawing2DGenerator, createSectionConfig } from '@ifc-lite/drawing-2d';

const generator = new Drawing2DGenerator();
await generator.initialize();

const config = createSectionConfig('y', 2.5, { projectionDepth: 5, scale: 50 });
const drawing = await generator.generate(meshes, config, {
  includeHiddenLines: true,
  includeEdges: true,
});

// Hatching is a separate pass, for callers rendering the drawing themselves:
// it returns the cut polygons' hatch as DrawingLine[]. `exportToSVG`'s
// `showHatching` does NOT consume these — it hatches `drawing.cutPolygons`
// with SVG patterns, so drawing these lines on top would hatch twice.
const hatchLines = generator.generateHatching(drawing);
console.log(`${hatchLines.length} hatch lines`);

generator.dispose();
```

## Streamed geometry

When the meshes are not one resident array (for example read back from local
storage in chunks), give `generateFromSource` a `DrawingMeshSource`. The
generator reads it in at most two passes (`'geometry'`, then `'occlusion'`
when hidden lines or an open surface need it) and keeps no mesh: each batch
can be released as soon as the generator asks for the next. Every pass must
yield the same meshes in the same order. The drawing equals `generate` over
one pass's meshes; an error thrown by the source, or an aborted
`options.signal`, rejects it.

```typescript
import type { Drawing2DGenerator, DrawingMeshSource, SectionConfig } from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';

declare const generator: Drawing2DGenerator, config: SectionConfig, signal: AbortSignal;
declare const chunks: number[];                                                            // the host's stored chunk ids
declare function leaseChunk(chunk: number): Promise<{ meshes: MeshData[]; release(): void }>; // reads one chunk back

const source: DrawingMeshSource = {
  async *pass() {
    for (const chunk of chunks) {
      const held = await leaseChunk(chunk);
      try { yield held.meshes; } finally { held.release(); }
    }
  },
};
const drawing = await generator.generateFromSource(source, config, { signal });
```

To push chunks instead (each lease released before the next), use a session. `finish()` throws until the occlusion phase has fed what `endGeometry()` asked for (every batch again for a depth raster, or the open-surface entities' meshes), so a skipped replay is refused rather than drawn without free edges:

```typescript
import type { Drawing2DGenerator, EntityKey, GeneratorOptions, SectionConfig } from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';

declare const generator: Drawing2DGenerator, config: SectionConfig, options: Partial<GeneratorOptions>;
declare const chunks: number[];                                                            // the host's stored chunk ids
declare function leaseChunk(chunk: number): Promise<{ meshes: MeshData[]; release(): void }>; // reads one chunk back
declare function chunksOf(entities: ReadonlySet<EntityKey>): number[];                     // the chunks holding these entities

const session = generator.beginDrawing(config, options);
for (const chunk of chunks) {
  const held = await leaseChunk(chunk);
  try { await session.addGeometry(held.meshes); } finally { held.release(); }
}
const needs = session.endGeometry();
// needs.depthRaster: feed every chunk again; otherwise only needs.openSurfaceEntities' meshes.
for (const chunk of needs.depthRaster ? chunks : chunksOf(needs.openSurfaceEntities)) {
  const held = await leaseChunk(chunk);
  try { session.addOcclusion(held.meshes); } finally { held.release(); }
}
const drawing = session.finish(); // or session.cancel()
```

## Graphic overrides

Apply named graphic presets (architectural, fire-safety, structural, MEP, monochrome) via the override engine:

```typescript
import {
  createOverrideEngine,
  getBuiltInPreset,
  ifcTypeCriterion,
} from '@ifc-lite/drawing-2d';

// Use a built-in preset
const fireSafety = getBuiltInPreset('preset-fire-safety');
const engine = createOverrideEngine(fireSafety?.rules);

// Or define custom rules
const custom = createOverrideEngine([
  {
    id: 'highlight-walls',
    name: 'Highlight load-bearing walls',
    enabled: true,
    priority: 10,
    criteria: ifcTypeCriterion(['IfcWall', 'IfcWallStandardCase']),
    style: { strokeColor: '#d62828', lineWeight: 0.7 },
  },
]);

// Resolve the style for an element
const result = engine.applyOverrides({
  expressId: 12345,
  ifcType: 'IfcWall',
  properties: { /* psets keyed by name */ },
});
console.log(result.style);
```

Built-in presets: `preset-3d-colors` (default), `preset-architectural`, `preset-structural`, `preset-mep`, `preset-fire-safety`, `preset-monochrome`. List them via `BUILT_IN_PRESETS` or look one up with `getBuiltInPreset(id)`.

## Drawing sheets

For presentation output, the package ships paper sizes, drawing frames, title blocks, scale bars, and north arrows as composable building blocks rather than a single one-shot helper. Bring in the pieces you need from the `sheet` module:

```typescript
import {
  // Paper
  PAPER_SIZE_REGISTRY,
  getDefaultPaperSize,
  // Frames
  createFrame,
  renderFrame,           // returns { svgElements, innerBounds }
  // Title blocks
  createTitleBlock,
  renderTitleBlock,      // returns { svgElements, ... }
  DEFAULT_TITLE_BLOCK_FIELDS,
  // Scale bar / north arrow — drawn inside the title block, via
  // renderTitleBlock's `extras` argument
  DEFAULT_SCALE_BAR,
  DEFAULT_NORTH_ARROW,
} from '@ifc-lite/drawing-2d';
```

Each renderer returns SVG fragments that you wrap in your own `<svg>` document — see the [2D Drawings Guide](https://ifclite.dev/docs/guide/drawing-2d/) for a worked sheet-composition example.

## DXF reference underlays

Import an existing DXF drawing (site plan, survey, coordination set) as a reference layer beneath a generated floor plan. `importDxf` parses ASCII DXF — `LINE`, `LWPOLYLINE`/`POLYLINE` (with bulge arcs), `CIRCLE`, `ARC`, `ELLIPSE`, `SPLINE`, `SOLID`/`TRACE`, `HATCH`, `TEXT`/`MTEXT`, `DIMENSION` blocks, and `INSERT`/`BLOCK` references — into world-plan geometry (metres, +Y = north; DXF and IFC are both Z-up) with per-layer visibility and resolved ACI/true colours and lineweights. `$INSUNITS` drives the unit conversion; unitless files with large extents are assumed to be millimetres (with a warning).

```typescript
import { importDxf, exportToSVG } from '@ifc-lite/drawing-2d';

const dxfResponse = await fetch('site-plan.dxf');
if (!dxfResponse.ok) throw new Error(dxfResponse.statusText);
const dxfFileText = await dxfResponse.text();
const underlay = importDxf(dxfFileText, 'site-plan.dxf');
// underlay.layers[n].paths / .fills / .texts, underlay.bounds, underlay.warnings

// Composite beneath an exported floor plan:
const svg = exportToSVG(drawing, {
  underlays: [{
    underlay,
    placement: { offsetX: 0, offsetY: 0, rotationDeg: 0, scale: 1 },
    layerVisibility: { 'A-SITE': true },
    opacity: 0.8,
  }],
});
```

Unsupported entity types are counted in `underlay.skipped` rather than failing the import; parse problems (missing blocks, spline approximations, unknown units) surface in `underlay.warnings`.

## DXF export

`exportToDXF(drawing, options?)` writes a `Drawing2D` as an ASCII DXF string (the `DXFExporter` class underneath), for handing a generated plan or section to CAD. A cardinal `x` section is written as seen from +X, the same orientation `exportToSVG` draws, and a plan is written north-up (Y up); `coordinateTransform` receives the points after those flips. Underlays (world plan coordinates, +Y north, as for `exportToSVG`) go through the same flips, so they stay on the drawing.

By default, DXF uses the drawing's appearance colours. Set `plotPenColors: true` to assign a distinct AutoCAD Color Index to each plot pen. The drawing guide lists the weights for a colour-dependent plot style table (CTB).

## GPU section cutting

`isGPUComputeAvailable()` reports whether WebGPU compute shaders are available; `GPUSectionCutter` runs the section cut on the GPU there. `SectionCutter` is the CPU path.

## To-scale PDF and view export helpers

The package does not write PDF itself. It ships the arithmetic and geometry a caller needs to print a drawing at an exact scale:

- `computePdfScaleLayout(bounds, scaleFactor, marginMm?)` returns the page size and world-to-millimetre transform. Pass the transform to `worldPointToPdfMm` or `worldLengthToPdfMm`, and pass the scale factor to `formatSheetScaleLabel`.
- `buildCameraSectionPlane` turns the current camera into a section plane, `clipMeshesToHalfSpace` clips meshes to its kept side on the CPU, and `projectWorldLineSeeds` turns world segments into drawing lines (`GeneratorOptions.extraLines`).
- `buildColorRaster` rasterizes flat-shaded surfaces as an RGBA underlay for the vector line work.

## Object styles

`DEFAULT_OBJECT_STYLES` holds the per-IFC-type cut and projection pens and cut-face hatch (Revit-like "Object Styles"). `resolveObjectStyle(ifcType, overrides?)` merges user overrides on top; `isIfcTypeVisible` and `getHiddenIfcTypes` answer which types the drawing should include, so callers can filter meshes first.

## API

See the [2D Drawings Guide](https://ifclite.dev/docs/guide/drawing-2d/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-litedrawing-2d).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
