---
"@ifc-lite/mutations": patch
"@ifc-lite/export": patch
---

Refuse to detach the derived `IfcxParam_Values` set by its GlobalId even before the property extractor is installed. A stored journal or snapshot that contains such a detach still loads, and the set stays visible and read-only. Restoring IFCX from STEP no longer removes a same-named property set when a replayed detach matches no set. The error for a detach that matches nothing now says that the set must have properties.
