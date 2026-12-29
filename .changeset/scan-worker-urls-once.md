---
"create-ifc-lite": patch
---

Scan JavaScript tokens once when checking packaged worker URLs during project creation. This avoids rebuilding a string of token labels for every position in a bundle.
