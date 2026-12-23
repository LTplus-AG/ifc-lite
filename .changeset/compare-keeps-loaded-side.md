---
"@ifc-lite/viewer": patch
---

Removing one of the two compared models no longer moves the other one to the opposite side. The side whose model is still loaded keeps it, and only the other side gets a new model. Before, removing model A could make the chosen model B the new A, so the comparison ran in the other direction and additions showed up as deletions.
