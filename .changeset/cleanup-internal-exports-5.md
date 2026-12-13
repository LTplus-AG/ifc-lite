---
"@ifc-lite/embed-sdk": patch
"@ifc-lite/geo": patch
"@ifc-lite/ids-agent": patch
"@ifc-lite/oci": patch
"@ifc-lite/rhino3dm": patch
"@ifc-lite/semantic": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/source-autodesk": patch
"@ifc-lite/source-buildagil": patch
"@ifc-lite/source-dropbox": patch
"@ifc-lite/source-msgraph": patch
"@ifc-lite/tiles3d": patch
"@ifc-lite/validate": patch
"@ifc-lite/wasm-lifecycle": patch
---

Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.
