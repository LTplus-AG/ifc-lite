---
"@ifc-lite/wasm": patch
---

The solar entry point (`@ifc-lite/wasm/solar`, not yet released) refuses a study with more than 732 civil-day spans instead of expanding each into up to 2,880 samples. The viewer sends at most one calendar year (about 368 spans). Receiver boundary simplification no longer depends on hash order, and requests are no longer deep-cloned before parsing.
