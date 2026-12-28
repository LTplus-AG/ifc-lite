---
'@ifc-lite/collab': patch
'@ifc-lite/viewer': patch
---

People who join a room now see every classification code of an element. Before, only the last code of each system arrived, for example `Pr_20` but not `Ss_25` when an element had both Uniclass codes. Each code is listed as a "Classification" property group with its link and description. `seedFromStep` takes them in the new optional field `classifications`.
