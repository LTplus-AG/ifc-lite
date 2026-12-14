---
"@ifc-lite/collab": patch
---

Decompose entity lifecycle and structured field operations out of `doc/entity.ts` into `doc/entity-core.ts` and `doc/entity-structured.ts`, and replace the `BodyInit` cast in `HttpBlobStore.put` with a safe `ArrayBuffer`-checked `Uint8Array` view (no public API changes).
