---
"@ifc-lite/ifcx": patch
---

A baked parametric object whose definition looks values up in a data package is no longer reported as `unverified` with that code when the packages in its record are the ones the definition pins. The digest of the definition covers them.
