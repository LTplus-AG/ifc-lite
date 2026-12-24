---
"@ifc-lite/viewer": patch
---

A large IFC file is no longer loaded whole, with up to 10 GiB of memory, when a file of the viewer that streaming needs is missing on the server. The viewer now treats it like any other of its files that is missing and leaves the model alone. When the browser itself can't stream, a file below 2 GiB still loads the ordinary way, and a message says why it needs more memory.
