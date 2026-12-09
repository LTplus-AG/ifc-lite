---
"@ifc-lite/wasm": patch
---

Recognise a slightly turned opening box as turned even when it sits far from the origin along another axis. The check that a box's bounds are the box itself now uses each axis's own f32 step instead of the step of the largest coordinate, so distance along one axis no longer hides a turn on another.
