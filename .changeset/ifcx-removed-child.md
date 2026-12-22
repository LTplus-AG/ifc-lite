---
"@ifc-lite/ifcx": patch
---

A child removed with a `null` edge now leaves the composed model with its subtree. `composeIfcx` and `composeFederated`, and with them `parseIfcx`, `parseFederatedIfcx`, `addIfcxOverlay` and `bakeLayers`, used to turn it into a root, so it was still listed and drawn. The final result decides: a node goes when nothing holds it any more and every edge it lost was lost to an explicit `null`. It stays when any edge still holds it, when its edge is set again or when it moved to another parent, and a node that never had a parent stays a root. A child displaced by another target on one of its edges always stays, so separate files that use one edge name for different children keep both. A child whose former parents all hang below it now is the new root, not a removed node. A type or material definition stays while a remaining node inherits it.
