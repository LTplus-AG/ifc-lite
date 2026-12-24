---
"@ifc-lite/parser": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

A length or angle unit with an SI prefix IFC does not define, such as `.BANANA.`, is now reported when geometry is built, on the browser console or the server's error output. It used to be read as plain metres or radians without a word. The file still loads at that scale. The native result cache no longer stores such a file, because a stored result would lose the report, so the server processes it again on every request. `@ifc-lite/parser` already reported such a length unit and now also reports one that a conversion factor is stated in; `lengthUnitSource` is then `'default'`. Read-only streaming takes such an angle unit as radians like the normal import, no longer as degrees. It does not report an unknown prefix yet.
