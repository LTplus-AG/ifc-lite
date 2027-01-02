# Federation Architecture

This document describes the architecture of IFClite's multi-model federation system, which enables loading and interacting with multiple IFC files simultaneously.

## Overview

Federation solves the real-world problem of BIM projects that span multiple files (architectural, structural, MEP, etc.). IFClite's federation system provides:

- **Collision-free ID space** across all loaded models
- **Unified selection and visibility** regardless of source model
- **Per-model lifecycle management** (add/remove/toggle)
- **O(1) ID resolution** between global and local IDs

## ID Management

### The Problem

Each IFC file uses express IDs starting from 1. When loading two files, entity `#42` in Model A and entity `#42` in Model B would collide.

### The Solution: FederationRegistry

The `FederationRegistry` (singleton in `@ifc-lite/renderer`) assigns each model a unique **ID offset** at load time:

```
┌─────────────────────────────────────────────────────────────┐
│ Global ID Space                                             │
│                                                             │
│  Model A (offset=0)   Model B (offset=A.end+1+H) Model C  │
│  ┌──────────────────┐  ┌──────────────────┐  ┌────────────┐│
│  │  IDs 1 - 5000    │  │  B.off+1 - +3000 │  │ B.end+H..  ││
│  │  (maxExpressId:   │  │  (maxExpressId:  │  │            ││
│  │   5000)           │  │   3000)          │  │            ││
│  └──────────────────┘  └──────────────────┘  └────────────┘│
└─────────────────────────────────────────────────────────────┘
```

The registry accepts the range `offset … offset + maxExpressId` (express id 0 is
valid at the registry boundary, although normal STEP entities start at 1). The next offset is
`offset + maxExpressId + 1 + OVERLAY_ID_HEADROOM` (H = 1,000,000): the headroom is
reserved so ids the mutation overlay allocates into a loaded model after load
(added walls, spaces, …) cannot collide with the next model's real entities while
the overlay stays within that 1,000,000-ID reservation.

The range can be larger than that and can grow after registration
(`packages/renderer/src/federation-registry.ts`,
`packages/renderer/src/retained-creation-range.ts`):

- Internally the next offset is `offset + overlayMaxExpressId + 1`. A retained
  `nextRetainedExpressId` can extend the reservation beyond `maxExpressId + H`
  when no first retained creation is present and the watermark fits.
  `firstRetainedExpressId` can reserve the gap before a retained creation
  within capacity.
- `extendModel` grows a fully published, overlay-free model's source ownership
  in place. Only the newest model also moves the next offset; an older model is
  clamped to its existing reservation.
- Progressive loaders call `reserveModel` first and publish contiguous local
  ranges with `publishRange`; overlay IDs publish from the headroom with
  `publishOverlayRange`, and `OverlayIdSpaceExhaustedError` is thrown when it
  runs out. For a registered model, `toGlobalId` throws when the local id has
  not been published; for an unregistered model it returns the input id.
  `fromGlobalId` returns `null` when the global id has no published range.
- The registry allows global ids through `MAX_SAFE_OFFSET` (2,000,000,000),
  within WebGPU's `r32uint` picking range. Registration throws if the source
  range would exceed this limit.

```typescript
// Registration (maxExpressId = highest expressId in the model)
const offset = federationRegistry.registerModel('arch', maxExpressId);

// To-global: O(1)
const globalId = federationRegistry.toGlobalId('arch', localExpressId);

// From-global: O(log N) binary search
const lookup = federationRegistry.fromGlobalId(globalId);
if (lookup) {
  const { modelId, expressId } = lookup;
}
```

### Server properties and authored IDs

Server-loaded geometry can arrive before its properties. `FederationRegistry.extendModel(modelId, maxExpressId, firstRetainedExpressId = 0)` publishes additional source IDs without moving the offset and returns the published ownership bound. Pass `view.getCreatedExpressIdBounds().lowest` as the first retained creation. These bounds count only entities the overlay created: live, forgotten (created then deleted), and stashed/undoable creations. Source-entity deletions and source-only allocator floors never block growth. Growth is refused if a retained creation overlaps the registered or incoming source range, or if the range is partly published or already carries published overlay ownership. When another reservation follows, source growth stops at the model's overlay headroom; source IDs beyond that bound remain unresolvable.

Retained creations above the new source maximum remain unpublished. If a reload leaves a gap before the first retained creation, the registry publishes that gap as reserved-unused ownership in the same notification as source growth. For example, reload with source max `990` and retained creations `1001..1005` publishes ownership through `1000`, so those creations can subsequently publish contiguously. The returned ownership bound includes the gap; it does not imply source entities exist there. Gap IDs cannot be allocated again. Registration accepts the first retained ID as the optional third argument to `registerModel`; the viewer supplies it from any retained mutation view. Fresh registration and progressive LandXML finalization use the same gap check. If the loaded source overlaps retained creations, the viewer discards those retained edits with a console warning on reload and on the first server hydration, since they would otherwise shadow source entities with the same IDs on read and export. A server re-hydration refuses overlapping creations before changing ownership, keeping the edits made against the loaded source. If the first retained ID cannot fit in overlay headroom or the safe global ID limit, the source still loads (clamped when necessary), the creations remain unpublishable, and editing stays blocked with `id-space-exhausted`. Refreshing a reserved gap is idempotent until an overlay is actually published. Existing stores and edits survive a refused refresh. This preserves retained IDs without aliasing another model or publishing a creation prematurely.

Use `hasOverlayCapacity(modelId, nextLocalId, count = 1)` before allocation, with the allocator's actual next ID and batch size. Earlier authored entities may still await lazy publication, so this query permits a gap between published ownership and the next allocation. Every model, including the newest reservation, stops at its reserved overlay headroom or global ID 2,000,000,000, whichever comes first. `subscribe(listener)` observes reservation and ownership changes; the listener receives the changed model ID, or `undefined` for a registry reset. The viewer uses these notifications and allocator callbacks to keep its reactive `hasOverlayCapacity` field current.

Use `canPublishOverlayFrom(modelId, firstLocalId, count = 1)` for the **next contiguous publication**, starting immediately after the published end. It is not an edit-permission check: after one lazy `addEntity`, the allocator has advanced while publication has not. `publishOverlayRange` and `previewOverlayGlobalId` validate this same predicate and throw `OverlayIdSpaceExhaustedError` with reason `id-space-exhausted` for capacity refusal; a contiguity error takes precedence. Queries and previews never publish ownership. Unknown models return `false`; callers handle the unregistered single-model fallback themselves.

`highestExistingExpressId(store)` reads the compact index maximum and deferred IDs without scanning redundant entity columns. In `packages/parser/src/columnar-parser.ts`, every table row comes from the prepared primary reference buckets; `columnar-entity-preparation.ts` excludes only property atoms into the separate deferred index. In `apps/viewer/src/utils/serverEntityTable.ts`, the same loop writes each table ID and adds it to the compact index. Transport/cache restoration preserves those paired columns. Therefore compact-store entity tables cannot raise the source maximum; map/indexless IFCX and collaboration stores still require the table scan.

The viewer constructs every allocating model view with an allocation floor above both `highestExistingExpressId(store)` from `@ifc-lite/mutations` and the registry's published ownership. A view retains its own allocator watermark, including deleted entities; clearing it still respects permanent published ownership. Hydration commits source data, ownership bounds and capacity together. Read-only facades do not configure an allocator. Full model clear drops unchanged views and their cached editors, while retaining pending edits for reload. Properties loading or initial failure also blocks authoring to prevent collisions with incoming source entities. A refresh failure before ownership changes (including network, decode and registry refusal) keeps the previous properties store and restores its previous settled run directly in one store commit. A superseded running record settles to idle, preserving loaded-store permission without claiming success. Failure without a previous store, or an error after ownership may have changed, fails the properties run and blocks editing. Success settles only after the model update and deferred capacity refreshers finish. Run-slot explicitly separates the failed activity row from the restored record through `lease.fail(error, { record })`; the activity tray retains the failure detail. The exported `ModelRange` type is unchanged.

### EntityRef Pattern

For unambiguous entity references across the codebase, the `EntityRef` pattern is used:

```typescript
interface EntityRef {
  modelId: string;    // Which model
  expressId: number;  // Local express ID within that model
}
```

This avoids any confusion about whether an ID is local or global.

## State Architecture

### ModelSlice (Zustand)

The `modelSlice` manages all loaded models:

```typescript
interface ModelSlice {
  models: Map<string, FederatedModel>;  // All loaded models
  activeModelId: string | null;          // Focus for properties panel

  // Actions
  addModel(model: FederatedModel): void;
  removeModel(modelId: string): void;
  setModelVisibility(modelId: string, visible: boolean): void;

  // ID resolution
  toGlobalId(modelId: string, expressId: number): number;
  fromGlobalId(globalId: number): { modelId: string; expressId: number } | null;
  resolveGlobalIdFromModels(globalId: number): { modelId: string; expressId: number } | null;
}
```

### FederatedModel

```typescript
// apps/viewer/src/store/types.ts (abridged)
interface FederatedModel {
  id: string;                          // UUID generated on load
  name: string;                        // filename by default, renameable
  ifcDataStore: IfcDataStore | null;   // parsed data model
  geometryResult: GeometryResult | null; // meshes carry globalIds, not raw expressIds
  visible: boolean;
  collapsed: boolean;                  // hierarchy panel state
  schemaVersion: SchemaVersion;
  idOffset: number;                    // from FederationRegistry
  maxExpressId: number;
}
```

## Data Flow

```mermaid
flowchart TD
    File1[IFC File 1] --> Parse1[Parse]
    File2[IFC File 2] --> Parse2[Parse]

    Parse1 --> Register1[Register Model 1<br/>offset = 0]
    Parse2 --> Register2[Register Model 2<br/>offset = maxId1 + 1 + headroom]

    Register1 --> Store[Zustand Store<br/>models Map]
    Register2 --> Store

    Store --> Hierarchy[Hierarchy Panel<br/>grouped by model]
    Store --> Renderer[WebGPU Renderer<br/>unified scene]
    Store --> Properties[Properties Panel<br/>active model focus]

    Click[User Click] --> RayCast[Ray Cast<br/>returns globalId]
    RayCast --> Resolve[Resolve globalId<br/>→ modelId + expressId]
    Resolve --> Properties
```

## Interaction Model

### Selection

When a user clicks an entity:

1. Ray casting returns a **globalId** from the GPU pick buffer
2. `resolveGlobalIdFromModels(globalId)` converts to `{ modelId, expressId }`
3. The selection store is updated with the `EntityRef`
4. Properties panel loads data from the correct model's data store
5. Hierarchy panel highlights the entity within its model group

### Visibility

Visibility operates at two levels:

- **Model-level**: `setModelVisibility(modelId, false)` hides all entities in a model
- **Entity-level**: `hiddenEntities` set contains global IDs of individually hidden entities

The renderer combines both levels: an entity is visible only if its model is visible AND it is not in the hidden set.

### Section Planes

Section planes cut through **all visible models** simultaneously. The section plane position and orientation are stored in `sectionSlice` and applied uniformly across the federated scene.

## Performance Characteristics

| Operation | Complexity | Notes |
|-----------|------------|-------|
| Register model | O(1) | Compute offset from max existing |
| toGlobalId | O(1) | Simple addition |
| fromGlobalId | O(log N) | Binary search on sorted ranges (typically 2-5 models) |
| resolveGlobalIdFromModels | O(n) | Uses Zustand state for reliability |
| Model visibility toggle | O(1) | GPU-level filtering |
| Entity selection | O(1) | Direct lookup after ID resolution |

## IFC5 Federated Layers

For IFC5 (IFCX) format, federation uses a **layer stack** model instead of ID offsets:

```typescript
// Layer-based composition (IFC5)
const result = await parseFederatedIfcx([
  { buffer: base, name: 'base.ifcx' },       // Weakest layer
  { buffer: overlay, name: 'overlay.ifcx' },  // Stronger layer
]);
// Properties from overlay override base
```

This is fundamentally different from IFC4 federation:

| Aspect | IFC4 Federation | IFC5 Federated Layers |
|--------|----------------|----------------------|
| **Mechanism** | ID offset ranges | Layer stack with priority |
| **Conflict resolution** | No conflicts (separate ID spaces) | Higher layer wins |
| **Use case** | Multiple distinct models | Overlay/amendment to base |
| **Property merging** | No merging (per-model) | Properties merged across layers |
