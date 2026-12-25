---
"@ifc-lite/geometry": patch
"@ifc-lite/wasm": patch
---

With out-of-core loading switched on, a file with an unknown SI prefix is reported once per load. The units are read again whenever that load still needs more of the file, and each read repeated the warning in the browser console.
