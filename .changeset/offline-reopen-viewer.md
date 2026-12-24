---
"@ifc-lite/viewer": patch
---

Reopening a model you opened before shows it sooner. The stored scene is drawn first, and the rest of the model's information follows right after it.

What you start before that, such as an export, a clash check or a flow, waits for it. A connected tool is told about a model once the model can be queried, and an earlier query is refused instead of answered with nothing.
