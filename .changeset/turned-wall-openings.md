---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

An opening in a wall or slab turned by less than 1° against the project axes is cut at its own size when it is turned with its host. It was cut as its bounds along the axes, which made a 1 m opening at 1° up to 17 mm too wide and could cut a recess through the core of a layered wall.

Two cases keep the earlier cut: a recess turned against a layer of its wall that it ends on (#14853), and an opening whose new cut fails or would leave the wall open while the earlier one is closed (#14857). That cut can still remove too much.
