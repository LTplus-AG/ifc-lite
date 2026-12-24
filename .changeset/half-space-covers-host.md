---
"@ifc-lite/wasm": patch
---

A half-space cut that covers a whole element now leaves nothing of it. Until now the cut was ignored, and the whole element stayed, when its plane lay within 0.1 % of the element's diagonal of a corner: 5 mm for a 4 m wall. The same goes for a cutter: if its own half-space removes all of it, it no longer cuts the element. A bounded half-space whose boundary is missing can still trim an element, but no longer delete it. A bounded half-space that removes a whole element is listed in the diagnostics as `DifferenceEmptiedHost`; that label used to mean that the cut was ignored.
