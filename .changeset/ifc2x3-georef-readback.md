---
"@ifc-lite/export": patch
"@ifc-lite/parser": patch
"@ifc-lite/sdk": patch
---

Use the same IFC2X3 georeferencing rules for edited sessions and reopened files. Preserve the site fallback for an unnamed zero conversion, read TargetCRS when the projected CRS name is absent, and refuse overflowing coordinates even when a later duplicate is finite.

Preserve each untouched property record when exporting an edited set with repeated property names.
