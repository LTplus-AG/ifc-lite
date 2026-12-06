---
"@ifc-lite/export": patch
"@ifc-lite/parser": minor
"@ifc-lite/sdk": patch
---

Use the same IFC2X3 georeferencing rules for edited sessions and reopened files. Preserve the site fallback for an unnamed zero conversion, read TargetCRS when the projected CRS name is absent, and refuse overflowing coordinates even when a later duplicate is finite.

Preserve each untouched property record when exporting an edited set with repeated property names.

An IFC2X3 update or replacement can preserve an existing unnamed CRS. Updating or replacing it with all offsets set to zero still requires a CRS name.
