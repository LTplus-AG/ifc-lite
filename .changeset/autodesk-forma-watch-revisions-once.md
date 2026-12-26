---
'@ifc-lite/source-autodesk': patch
---

Checking for new versions on open Autodesk Forma proposals reads each site's proposal pages at most once per check and stops paging as soon as every open proposal is found, avoiding repeated page fetches when several proposals from the same site are open.
