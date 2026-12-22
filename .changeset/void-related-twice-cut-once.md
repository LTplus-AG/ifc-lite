---
"@ifc-lite/wasm": patch
---

An opening that two `IfcRelVoidsElement` records relate to the same host is now cut from it once. Before, the host's opening list named it twice and the second cut ran against a wall the first had already opened.
