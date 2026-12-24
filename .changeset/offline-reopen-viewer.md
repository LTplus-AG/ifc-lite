---
"@ifc-lite/viewer": patch
---

Reopening a model you opened before shows it sooner. The stored scene is drawn first, and the rest of the model's information follows right after it.

What you start before that, such as an export, a clash check or a flow, waits for it. For connected tools, `model:loaded` now comes later on every load: once, when the model can be queried, and no longer when the load starts. While a reopened model is on screen but still being read, calls that read or change model data, or that measure, select, isolate, hide or show elements, throw "The model is still being read" instead of answering with nothing. An error in a connected tool's own event listener is written to the console and no longer disturbs the load.
