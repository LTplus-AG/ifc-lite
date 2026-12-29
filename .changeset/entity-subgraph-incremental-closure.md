---
"@ifc-lite/export": patch
---

Extend the existing entity subgraph reference closure in place when adding inverse material appearances, presentation maps, and owning grids instead of restarting a full closure walk for each root. This avoids repeatedly re-scanning already-visited geometry and shared resources during authoring remeshes while keeping exported STEP bytes identical.
