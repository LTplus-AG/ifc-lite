---
"@ifc-lite/geometry": patch
---

Report unusable IFC length units on the main thread and in worker loads. When other projects remain usable, the warning includes the number of omitted products and up to ten express IDs.

A synchronous load now throws when all length units are unusable. Streams retain the refusal and completion events.

A jobless geometry scan now rejects empty bytes, ZIP archives and non-STEP input with guidance on what to supply.

Large browser loads now explain main-thread processing or private worker copies once and link to worker setup guidance.
