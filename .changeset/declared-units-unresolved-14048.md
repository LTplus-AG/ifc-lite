---
"@ifc-lite/parser": patch
"@ifc-lite/wasm": patch
---

A unit the file declares but the reader cannot convert now shows no unit instead of the SI default or part of itself. In the native reader this covers a derived unit with an unreadable or cyclic element, a context-dependent unit and a unit with an offset such as Fahrenheit. In `@ifc-lite/parser` it covers a derived unit with no readable element. The native reader also keeps the first of several monetary units, as `@ifc-lite/parser` does.
