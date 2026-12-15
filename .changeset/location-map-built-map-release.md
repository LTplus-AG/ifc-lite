---
'@ifc-lite/viewer': patch
---

Release a location map that fails after it is built: its WebGL context, painter and listeners are freed and it counts against the session's map limit, so the panel falls back to its no-map view rather than leaking the context. Drop the painter-less map branch that MapLibre has not produced since 6.7.
