---
"@ifc-lite/renderer": patch
---

The snap corner markers are withdrawn as soon as a frame changes what a pick can
hit: hiding a model or an IFC class, isolating a storey or elements, or cutting a
section. They used to stay drawn over geometry that was no longer shown until the
pointer moved, because only a raw hide or isolate change in the viewer cleared them.
