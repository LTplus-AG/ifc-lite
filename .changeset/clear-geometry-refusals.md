---
"@ifc-lite/geometry": minor
---

Report unusable IFC length units on the main thread and in worker loads. When other projects remain usable, the warning includes the number of scheduled products skipped during meshing and up to ten express IDs.

Loads keep their existing results and warn when a project with scheduled products has no usable conversion to metres. Streams emit `unitRefused` once and set `partial` when other projects have usable units. The engine can schedule products with no shape. Projects with no scheduled jobs stay quiet.

Fully refused small loads now complete without emitting an empty `batch`.

The worker pool emits `unitRefused` when the first affected jobs arrive, which can be later than `rtcOffset`.

A jobless geometry scan now warns about empty bytes, ZIP archives and non-STEP input with guidance on what to supply.

Large browser loads now explain main-thread processing or private worker copies once and link to worker setup guidance.
