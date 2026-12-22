---
"@ifc-lite/mcp": minor
---

When the viewer shows a model the token may not read, the viewer tools and the viewer status say that a viewer is open and leave out the model, the selection and the address. `viewer_wait_for_selection` waits for a pick in a model the token may read, and subscribers get no notice of a pick in another one.

**For callers with `modelIds`:** in that case `viewer_status` and the resource `ifc-lite://viewer/status` leave out `url`, `port`, `startedAt` and `clientCount`, and `viewer_open` fails with `UNSUPPORTED_OPERATION` and an error that names no model. It failed with `INTERNAL_ERROR` before.
