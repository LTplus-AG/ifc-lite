# Extending the Parser

Learn to extend IFClite with custom functionality.

## Extension Points

```mermaid
flowchart TB
    subgraph Parser["Parser (TypeScript)"]
        Custom["Custom decoders"]
        Schema["Schema (codegen)"]
    end

    subgraph Geometry["Geometry (Rust: ifc-lite-geometry)"]
        Processor["Representation processors"]
        Profile["Profile handlers"]
    end

    subgraph Renderer["Renderer"]
        Shader["Custom shaders (advanced)"]
        Material["Visibility / render options"]
    end

    Parser --> Geometry --> Renderer
```

## Custom Entity Decoders

### Creating a Decoder

`EntityRef` carries `expressId`, `type`, `byteOffset`, `byteLength` and
`lineNumber`. Read `GlobalId` and `Name` from the entity table (`store.entities`)
in loops. Reserve `extractEntityAttributesOnDemand` for single-entity detail
views, because it re-parses the STEP source buffer on every call.

```typescript
import {
  type IfcDataStore,
  type EntityRef,
  expandTypes,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
} from '@ifc-lite/parser';
import { findPropertyInSets } from '@ifc-lite/query';

// Define custom entity interface
interface CustomDoorData {
  expressId: number;
  globalId: string;
  name: string;
  width: number | null;
  height: number | null;
  isExternal: boolean | null;
  fireRating: string; // IfcLabel, e.g. 'EI30' or 'REI 60'
}

// Create custom decoder
class DoorDecoder {
  constructor(private store: IfcDataStore) {}

  decode(entity: EntityRef): CustomDoorData {
    // Use cached EntityTable getters for core attributes (never extractEntityAttributesOnDemand in loops).
    const globalId = this.store.entities.getGlobalId(entity.expressId);
    const name = this.store.entities.getName(entity.expressId);

    // Use on-demand extraction for property/quantity sets on the matched subset.
    const psets = extractPropertiesOnDemand(this.store, entity.expressId);
    const qsets = extractQuantitiesOnDemand(this.store, entity.expressId);

    // Sets can share a name. Take the first matching property in set order.
    const findProp = (psetName: string, propName: string) =>
      findPropertyInSets(psets, psetName, propName)?.value;
    const findQuantity = (qtyName: string) =>
      qsets.flatMap(q => q.quantities).find(qty => qty.name === qtyName)?.value;
    const external = findProp('Pset_DoorCommon', 'IsExternal');

    return {
      expressId: entity.expressId,
      globalId,
      name: name || 'Unknown Door',
      width: findQuantity('Width') ?? null,
      height: findQuantity('Height') ?? null,
      isExternal: typeof external === 'boolean' ? external : null,
      fireRating: String(findProp('Pset_DoorCommon', 'FireRating') ?? '')
    };
  }

  decodeAll(): CustomDoorData[] {
    // The index lists exact types only; expandTypes adds subtypes such as IFCDOORSTANDARDCASE
    const doorIds = expandTypes(['IfcDoor'], this.store.schemaVersion)
      .flatMap(type => this.store.entityIndex.byType.get(type) ?? []);
    return doorIds.map(id => {
      const ref = this.store.entityIndex.byId.get(id)!;
      return this.decode(ref);
    });
  }
}

// Usage
const doorDecoder = new DoorDecoder(store);
const doors = doorDecoder.decodeAll();
```

`Width` and `Height` are the numbers as recorded. Each uses its own unit if the
file gives one, otherwise the project unit. Either can be absent even when the
door has `OverallWidth` and `OverallHeight`. Missing `IsExternal` means unknown.

### Streaming Decoder

Stream and decode entities as geometry is processed:

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';
import { type IfcDataStore, expandTypes, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { findPropertyInSets } from '@ifc-lite/query';

class StreamingDecoder<T> {
  private handlers = new Map<string, (expressId: number, store: IfcDataStore, buffer: Uint8Array) => T>();

  register(type: string, handler: (expressId: number, store: IfcDataStore, buffer: Uint8Array) => T): void {
    this.handlers.set(type, handler);
  }

  async *decode(
    store: IfcDataStore,
    buffer: Uint8Array,
    geometry: GeometryProcessor
  ): AsyncGenerator<T> {
    // One entity can emit several meshes (one per material or part)
    const seen = new Set<number>();
    for await (const event of geometry.processAdaptive(buffer)) {
      if (event.type === 'unitRefused') {
        throw new Error('Unusable length unit');
      }
      if (event.type === 'batch') {
        for (const mesh of event.meshes) {
          if (seen.has(mesh.expressId)) continue;
          seen.add(mesh.expressId);
          const entityRef = store.entityIndex.byId.get(mesh.expressId);
          if (entityRef) {
            const handler = this.handlers.get(entityRef.type);
            if (handler) {
              yield handler(mesh.expressId, store, buffer);
            }
          }
        }
      } else if (event.type === 'complete' && event.skippedHungElements) {
        throw new Error('Geometry skipped some elements');
      }
    }
  }
}

// Usage
const decoder = new StreamingDecoder<{ expressId: number; fireRating: string }>();
const decodeDoor = (expressId: number, store: IfcDataStore) => {
  const sets = extractPropertiesOnDemand(store, expressId);
  const rating = findPropertyInSets(sets, 'Pset_DoorCommon', 'FireRating');
  return { expressId, fireRating: String(rating?.value ?? '') };
};
// entityRef.type is the exact STEP class; expandTypes adds subtypes such as IFCDOORSTANDARDCASE
for (const type of expandTypes(['IfcDoor'], store.schemaVersion)) {
  decoder.register(type, decodeDoor);
}

const geometry = new GeometryProcessor({ enableInstancing: false });
try {
  for await (const door of decoder.decode(store, new Uint8Array(buffer), geometry)) {
    console.log(door);
  }
} finally {
  geometry.dispose();
}
```

Use the same STEP bytes for `buffer` and for the completeness-checked `store`.
This emits once per meshed door ID. A door without a mesh produces no output.

## Custom Geometry Processors

Geometry generation is not pluggable from TypeScript. Meshing runs in the Rust
`ifc-lite-geometry` crate (compiled to WASM), so a new representation or profile
handler is added by contributing a processor to that crate rather than by
registering a class at runtime:

- Representation and profile handling lives in `rust/geometry/src/processors/`
  and `rust/geometry/src/profiles/`.
- `representation/` owns `ProductShape`, `Select::Meshed` and the decoder-only
  `RepresentationWalk`; product admission bounds the selected roots before
  meshing. Keep representation traversal there.
- `GeometryRouter` (`rust/geometry/src/router/mod.rs`) drives `ProductControl`
  and `MappingControl` in `program/`. Their plain items reach `ItemControl`
  (wrapped by `CacheControl` where item caching applies), which selects the
  processor from `router/processor_registry.rs`. Add processor support at that
  registry boundary; keep frame handling, reports and cache publication in the
  shared controllers.
- See [Geometry Pipeline](../architecture/geometry-pipeline.md) for how a
  representation flows from the parser to a mesh.

On the TypeScript side, `GeometryProcessor` from `@ifc-lite/geometry` is a
concrete driver, not an extension point: it exposes `init()`,
`process(buffer, entityIndex?)` (returns a `GeometryResult`), plus the
streaming iterators `processStreaming(buffer)` and
`processAdaptive(buffer, options?)`. To customize output, consume that result
and transform the `MeshData[]` yourself:

```typescript
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

const gp = new GeometryProcessor({ enableInstancing: false });
const meshes: MeshData[] = [];
try {
  await gp.init();
  for await (const event of gp.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') meshes.push(...event.meshes);
    if (event.type === 'complete' && event.skippedHungElements) {
      throw new Error('Geometry skipped some elements');
    }
  }
} finally {
  gp.dispose();
}

// Post-process the produced meshes (custom simplification, tagging, etc.),
// without type geometry: shapes of IFC type objects that have no place in the building.
// Positions are relative to `mesh.origin`: render position = origin + position.
// For a type library, selectModelMeshes keeps unused types when the file has no placed parts.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
const processed = meshes
  .filter((m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''))
  .map((mesh) => transformMesh(mesh));
```

## Schema Extensions

### Adding Custom Entity Types

The IFC entity schema is generated from the official EXPRESS definitions at
build time, not registered at runtime. To add or change entity definitions,
regenerate the schema with `@ifc-lite/codegen` from a modified EXPRESS file and
rebuild the parser:

```typescript
import { parseExpressSchema, generateTypeScript } from '@ifc-lite/codegen';

const schema = parseExpressSchema(expressSource);
const generated = generateTypeScript(schema);
// generated.entities / .types / .enums / .selects / .schemaRegistry are TS source.
```

The committed generated code lives in several places that must stay in step:
`packages/codegen/generated/{ifc4,ifc4x3,ifc2x3}`, the parser copy in
`packages/parser/src/generated` (IFC4 in full, plus only `schema-registry.ts`
under `ifc4x3/` and `ifc2x3/`), and the Rust registries in
`rust/core/src/generated/`. Regenerate with the codegen CLI (`pnpm --filter
@ifc-lite/codegen generate:ifc4`, `generate:ifc4x3`, `generate:ifc2x3`; see
`packages/codegen/INTEGRATION.md` for copying into the parser), then run
`pnpm check:codegen-sync`, which regenerates every target into a temp
directory and fails on any committed file that differs.

For one-off vendor extensions whose schema you do not control, do not extend the
schema. Read the raw attributes of unknown entities on demand instead (see the
on-demand extractors above and [Custom Queries](custom-queries.md)).

### Custom Property Extractors

There is no `PropertyExtractor` base class to subclass. Compose the standalone
`extractPropertiesOnDemand` helper with your own function instead:

```typescript
import { extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { findPropertyInSets } from '@ifc-lite/query';

function extractCustom(store: IfcDataStore, expressId: number): Record<string, unknown> {
  const psets = extractPropertiesOnDemand(store, expressId);
  const findProp = (psetName: string, propName: string) =>
    findPropertyInSets(psets, psetName, propName)?.value;

  return {
    isExternal: Boolean(findProp('Pset_WallCommon', 'IsExternal')),
    fireRating: String(findProp('Pset_WallCommon', 'FireRating') ?? ''), // IfcLabel text
  };
}
```

## Renderer Extensions

### Custom Shaders

```typescript
import { Renderer } from '@ifc-lite/renderer';

const customVertexShader = `
  struct Uniforms {
    viewProjection: mat4x4<f32>,
    model: mat4x4<f32>,
    customParam: f32,
  }

  @group(0) @binding(0) var<uniform> uniforms: Uniforms;

  @vertex
  fn main(@location(0) position: vec3<f32>) -> @builtin(position) vec4<f32> {
    // Custom vertex transformation
    let modified = position * uniforms.customParam;
    return uniforms.viewProjection * uniforms.model * vec4(modified, 1.0);
  }
`;

const customFragmentShader = `
  @fragment
  fn main() -> @location(0) vec4<f32> {
    // Custom fragment coloring
    return vec4(1.0, 0.0, 0.0, 1.0);
  }
`;

// Note: Custom shader registration is an advanced feature
// Requires extending the renderer's pipeline
```

!!! note "Custom Rendering"
    Custom shaders are not exposed in the current public API. Per-entity
    colours are: pass an expressId-to-RGBA map to
    `renderer.getScene().setColorOverrides(overrides, device, pipeline)`
    (device and pipeline from `renderer.getGPUDevice()` and
    `renderer.getPipeline()`; both can return `null`, so check them first).

### Visibility-Based Highlighting

For highlighting specific entities, use visibility controls:

```typescript
import { Renderer } from '@ifc-lite/renderer';

class HighlightManager {
  isolated: Set<number> | null = null;
  hidden = new Set<number>();
  selected = new Set<number>();

  isolate(expressIds: number[]): void {
    this.isolated = new Set(expressIds);
  }

  hide(expressIds: number[]): void {
    expressIds.forEach(id => this.hidden.add(id));
  }

  select(expressIds: number[]): void {
    this.selected = new Set(expressIds);
  }

  clearAll(): void {
    this.isolated = null;
    this.hidden.clear();
    this.selected.clear();
  }

  applyToRenderer(renderer: Renderer): void {
    renderer.render({
      isolatedIds: this.isolated,
      hiddenIds: this.hidden,
      selectedIds: this.selected
    });
  }
}
```

## Plugin System

!!! note "Illustrative pattern"
    `IfcLitePlugin` and `PluginManager` below are not ifc-lite APIs; they show
    one way to structure your own code. The extension points that ship are
    `@ifc-lite/extensions` (manifests, capabilities, UI slots) and
    `@ifc-lite/plugin-api` (file-source plugins); see
    [Extensions](../guide/extensions.md) and
    [Authoring Extensions](../guide/extension-authoring.md).

Use both blocks together with the same model buffer. Import `IfcParser` and
`IfcDataStore` types from `@ifc-lite/parser`, `MeshData` from
`@ifc-lite/geometry`, `Renderer` from `@ifc-lite/renderer` and `IfcQuery` from
`@ifc-lite/query`.

### Creating a Plugin

```typescript
interface IfcLitePlugin {
  name: string;
  version: string;

  // Lifecycle hooks
  onInit?(context: PluginContext): void;
  onParse?(store: IfcDataStore): void;
  onGeometry?(meshes: MeshData[]): void;
  onRender?(renderer: Renderer): void;
  onDispose?(): void;
}

interface PluginContext {
  parser: IfcParser;
  renderer: Renderer;
  query: IfcQuery;
}

// Example plugin
class AnalyticsPlugin implements IfcLitePlugin {
  name = 'analytics';
  version = '1.0.0';

  onParse(store: IfcDataStore): void {
    console.log('Parse statistics:', {
      entities: store.entities.count,
    });
  }
}
```

### Plugin Manager

```typescript
import { parseModel } from '@ifc-lite/parser';

class PluginManager {
  private plugins: IfcLitePlugin[] = [];

  register(plugin: IfcLitePlugin): void {
    this.plugins.push(plugin);
    console.log(`Registered plugin: ${plugin.name} v${plugin.version}`);
  }

  async init(context: PluginContext): Promise<void> {
    for (const plugin of this.plugins) {
      await plugin.onInit?.(context);
    }
  }

  onParse(store: IfcDataStore): void {
    for (const plugin of this.plugins) {
      plugin.onParse?.(store);
    }
  }

  // ... other lifecycle methods
}

// Usage
const plugins = new PluginManager();
plugins.register(new AnalyticsPlugin());

const { store, report } = await parseModel(buffer);
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete IFC scan: ${report.completeness}`);
}
plugins.onParse(store);
```

## Best Practices

### 1. Keep Extensions Focused

<!-- docs-check: skip -->
```typescript
// Good: Single responsibility
class FireRatingExtractor {
  extract(store: IfcDataStore, expressId: number): string | null { ... } // IfcLabel
}

// Bad: Too many responsibilities
class EverythingExtractor {
  extractFireRating(store: IfcDataStore, expressId: number): string { ... }
  extractMaterials(store: IfcDataStore, expressId: number): Material[] { ... }
  // ...
}
```

### 2. Use TypeScript Generics

```typescript
class TypedDecoder<T> {
  constructor(
    private decode: (entity: EntityRef) => T
  ) {}

  decodeAll(entities: EntityRef[]): T[] {
    return entities.map(this.decode);
  }
}

const doorDecoder = new TypedDecoder<CustomDoorData>(decodeDoor);
```

### 3. Handle Errors Gracefully

```typescript
class SafeExtractor {
  extract(store: IfcDataStore, expressId: number): Record<string, unknown> | null {
    try {
      return this.doExtract(store, expressId);
    } catch (error) {
      console.warn(`Failed to extract #${expressId}:`, error);
      return null; // Return null instead of throwing
    }
  }

  // Your real extraction logic goes here.
  private doExtract(store: IfcDataStore, expressId: number): Record<string, unknown> {
    return {};
  }
}
```

## Next Steps

- [API Reference](../api/typescript.md) - Full API documentation
- [Architecture](../architecture/overview.md) - System design
