---
"@ifc-lite/server-bin": patch
---

The 400 for an upload that is not IFC-SPF now names every header the server
accepts: `ISO-10303-21;`, `ISO 10303-21;` or `ISO10303-21;`, in any letter case.
It used to name only `ISO-10303-21;`.
