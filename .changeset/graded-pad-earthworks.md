---
"@ifc-lite/tiles3d": minor
"@ifc-lite/site-context": minor
"@ifc-lite/cli": minor
---

Compute cut and fill volumes for grading pads on a terrain mesh through the context WASM runtime, site-context API and CLI. Optionally return a graded mesh and export a LandXML 1.2 surface. The volumes cover the pads; the slopes around them are reported separately. When the context core refuses a request, the promise now rejects with an `Error` that carries the reason instead of a plain string.
