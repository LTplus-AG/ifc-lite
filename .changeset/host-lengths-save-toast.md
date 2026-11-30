---
"@ifc-lite/host-protocol": minor
"@ifc-lite/viewer": patch
---

Hosts: the viewer and the published JSON Schemas now accept the same strings. A saved view's model ids and GlobalIds, and a clash decision's `legacyKey` and `comment`, are counted in code points as the schemas' `maxLength` counts them, so an id or comment with characters outside the Basic Multilingual Plane is no longer refused by the viewer after passing the schema. The package exports `codePointLength()` and `withinCodePoints()` for hosts that check lengths themselves. "Save view" reports `{ ok: false, error }` instead of handing over a view with more than 200,000 named hidden or isolated elements, which the viewer would refuse to apply again. With a host attached, its toast now says the view was handed over for saving rather than saved, since the host stores it and may still ask for a name or refuse (#12110, #12169).
