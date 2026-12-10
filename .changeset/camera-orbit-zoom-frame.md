---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Replace spherical-angle camera orbiting with a continuous orthonormal rigid-frame turntable (exact `±90.0°` horizon-locked stop, smooth horizontal plan-spin at `±90.0°`, zero diagonal wobble or pivot drift on off-center pivots, and singularity-free preset frame interpolation). Make perspective and orthographic zoom scale-aware with a healthy forward target depth floor, near-plane stray probe protection, and a conserved-budget tactile standoff detent that allows deliberate interior push-through and guaranteed fast zoom-out recovery.
