---
"@ifc-lite/mcp": patch
---

When the viewer shows a model the token may not read, the viewer tools and the viewer status say that a viewer is open and leave out the model, the selection and the address. `viewer_wait_for_selection` waits for a pick in a model the token may read, and subscribers get no notice of a pick in another one.
