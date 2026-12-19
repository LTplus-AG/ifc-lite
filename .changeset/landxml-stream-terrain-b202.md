---
"@ifc-lite/wasm": patch
---

Streamed LandXML import (`createLandXmlTinStreamSession`) now stops alignment display sampling at the first curve or spiral that would take it past the 250,000-point budget, as the whole-document path already did. Before, it kept sampling the segments after that one, so a malformed curve further along could still produce an `alignment_render_refusal` record the whole-document render data never contained. The `alignment_render_truncated` record is unchanged and still reports `true`.

The streamed plan records now share one alias resolver across the document, so a long `pntRef` chain is walked once rather than once per record. Streamed records no longer allocate a JSON copy just to measure their size. Faceless TIN synthesis adds its generated points only when it also adds the faces. None of these three changes alters the output.
