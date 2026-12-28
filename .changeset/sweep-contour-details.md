---
"@ifc-lite/wasm": patch
---

Experimental GPU tessellation now keeps revolved solids and surface-curve sweeps on the CPU when simplifying a thin profile would remove too much of a peak or dent. The check accounts for distance from the rotation axis. GPU tessellation remains off by default.
