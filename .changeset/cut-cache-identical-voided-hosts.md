---
"@ifc-lite/wasm": patch
"@ifc-lite/cli": patch
---

Voided elements that are exact copies of each other (the same body and the same openings, placed relative to the element) now have their openings cut once per group. Each copy gets the first one's cut, moved by its own placement, instead of repeating the boolean. A model with 8,000 identical perforated plates meshes in 0.28 s instead of 8.7 s. Copies keep their own ids, colours and mapped items. Set `IFC_LITE_CUT_CACHE=off` to cut every element separately.
