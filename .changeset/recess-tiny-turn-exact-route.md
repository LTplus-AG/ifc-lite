---
"@ifc-lite/wasm": patch
---

Keep a flush recess in a wall turned by float noise on the exact route. The check that the authored recess box holds only air now forgives half a grid step along its depth, as the rectangle fallback already does, so a core face leaning a micrometre into the box no longer sends the recess through the core.
