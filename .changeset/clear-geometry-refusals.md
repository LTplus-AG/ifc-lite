---
"@ifc-lite/geometry": minor
---

Report unusable IFC length units on the main thread and in worker loads. When other projects remain usable, the warning includes the number of scheduled products skipped during meshing and up to ten express IDs.

Loads keep their existing results. If an unusable length unit affects scheduled products, streams emit `unitRefused` once. The event sets `partial: true` when other projects have usable units. Workers send it with the first affected jobs, which can be later than `rtcOffset`. A small adaptive load with scheduled products and no usable unit now finishes without an empty `batch`.

If no products are scheduled and the entire file has unusable units, the main-thread stream and worker pool still emit `unitRefused` after `rtcOffset` and before `complete`. The small-file path through `processAdaptive()` keeps its empty batch without a refusal event.

If only some projects have unusable units and none of their products are scheduled, streams no longer emit a false alarm. The engine can schedule products with no shape. A valid empty DATA section with usable units stays quiet.

A jobless geometry scan now warns about empty bytes, ZIP archives and non-STEP input with guidance on what to supply.

Large browser loads now explain main-thread processing or private worker copies once and link to worker setup guidance.
