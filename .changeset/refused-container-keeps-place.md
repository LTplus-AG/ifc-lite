---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

A building, a storey or another spatial container whose STEP record is too large to read keeps its place in the hierarchy of the Rust data model, which the server and the cache use (#14718). Before, the container and everything under it dropped out, although those records were valid. The container has its class, and its GlobalId and Name when they stand in the first 4,096 bytes of the record; its other attributes stay empty, also the elevation of a storey. The warning says so. Elements too large to read are still left out, and so is a container with a syntax error, with what is under it.

The data model key moves to `-datamodel-v16`, so the server parses a file again the next time a client uploads it. A model opened only by its hash answers `404` until you upload the original file again.
