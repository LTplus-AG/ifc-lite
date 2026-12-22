---
"@ifc-lite/wasm": patch
---

The experimental retained engine now releases the storage it charged for a copy of a retained value when a budget refuses that copy part way. Before, the parts already copied stayed charged. This covers single copies and copies into and out of the retained source cache; other retained steps still charge their storage as they go.
