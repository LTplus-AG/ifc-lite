---
"@ifc-lite/renderer": minor
---

Add the `@ifc-lite/renderer/unbounded` O(1)-VRAM streaming tile & HLOD layer (`UnboundedTileLayer`, backed by fixed-page GPU pools, RTE section-plane/clip-box uniforms, O(tile) hide/isolate/multi-select visibility patching, and dedicated untagged 32-bit GPU picking) plus `Renderer.setExternalTileLayer` / `getExternalTileLayer` hooks.
