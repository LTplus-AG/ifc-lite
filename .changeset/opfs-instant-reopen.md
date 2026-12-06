---
"@ifc-lite/data": patch
"@ifc-lite/parser": patch
"@ifc-lite/renderer": minor
"@ifc-lite/viewer": patch
---

Add a versioned OPFS zero-copy snapshot cache and offline app-shell Service Worker for instant, offline-capable model re-open:

- `@ifc-lite/data`: build `EntityTable` lookup indexes lazily and binary-search sorted `expressId` columns on cache/OPFS rehydration.
- `@ifc-lite/parser`: resolve single-entity `getProperties`/`getQuantities` in O(degree) via `RelationshipType.DefinesByProperties` when on-demand maps are lazy and unmaterialized.
- `@ifc-lite/renderer`: extend finished-scene snapshots (revision 5) with optional compact GPU pages + LOD1 buffers, zero-copy `Uint8Array` subview decoding, `sceneSnapshotPolicyCompatible` (`f32` snapshot adoption on quantized renderers), `Picker.waitLanesReady()` for immediate lane picking after snapshot adoption, pristine-capture preservation across `requantizeEarlyBatches`, and `queue.writeTexture` upload for `SymbolicTextAtlas`.
- `@ifc-lite/viewer`: add a dedicated-worker OPFS binary snapshot store (`gpu.bin`, `meta.bin`, `source.bin` with CRC-32 + payload checksum verification, format-version invalidation, non-destructive LRU eviction, cached georeference doctor facts, and cached symbolic overlays), pre-warm the WebGPU viewport, and emit a COOP/COEP-preserving offline app-shell Service Worker (`sw.js`).
