---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Make 3D camera panning adaptive and 1:1 cursor-locked across perspective and orthographic modes: sample the grabbed surface depth `d_pan` at pan start (CPU raycast or gated `#8769` GPU depth probe with bounded empty-sky fallback), scale perspective pan by `2 * d_pan * tan(fov / 2) / canvasHeight` and orthographic pan by `2 * orthoSize / canvasHeight` using CSS pixel extents (`#5383`), keep pan inertia continuous and scale-invariant, and enforce `#7493` RTE envelope admission atomically across mouse drag, wheel/trackpad, and touch pan gestures.
