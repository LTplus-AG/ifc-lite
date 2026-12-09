---
"@ifc-lite/data": patch
"@ifc-lite/parser": minor
"@ifc-lite/renderer": minor
---

Prepare data, parser, and renderer foundations for zero-copy instant model re-open:

- `@ifc-lite/data`: build `EntityTable` lookup indexes lazily and binary-search sorted `expressId` columns on cache/OPFS rehydration.
- `@ifc-lite/parser`: add opt-in `directLazyLookup: true` on `attachDataStoreAccessors` to resolve single-entity `getProperties`/`getQuantities` via `RelationshipType.DefinesByProperties` when on-demand maps are lazy and unmaterialized (O(degree) for single-set entities; multi-set ordering lazily caches `byType` ranks once per store).
- `@ifc-lite/renderer`: extend finished-scene snapshots (revision 6) with optional compact GPU pages + LOD1 buffers, zero-copy `Uint8Array` subview decoding, `sceneSnapshotPolicyCompatible` (`f32` snapshot adoption on quantized renderers), `Picker.waitLanesReady()` for immediate lane picking after snapshot adoption, pristine-capture preservation across `requantizeEarlyBatches`, and `queue.writeTexture` upload for `SymbolicTextAtlas`.
