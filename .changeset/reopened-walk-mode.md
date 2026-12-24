---
'@ifc-lite/viewer': patch
---

Walk mode now reads the stored ordinary shapes of a model reopened from the browser cache, so you stand on ordinary floors and collide with ordinary walls instead of falling through them. While those shapes are read back, Walk mode waits and shows a status hint; if the stored copy cannot be read or the model was turned or aligned since reopening, it refuses with a message instead of spawning onto a partial model.
