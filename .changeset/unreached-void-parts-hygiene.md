---
"@ifc-lite/wasm": patch
---

Parts of an element with openings that no opening reaches now keep their faces and area as on an element without openings (#14427). Source hygiene (`Watertight` vs `BooleanOperand`) and void cutting are applied per connected component after the element's openings are classified, so unreached small parts are no longer stripped by boolean-operand cleanup or merged on the exact cut route.
