---
"@ifc-lite/renderer": patch
---

Split large compact mesh uploads across frames using the time spent placing geometry. Count compact uploads and batch preparation against streaming time budgets so the viewer can handle input between batches.
