---
"@ifc-lite/wasm": patch
---

Native georeferencing now skips an `IfcSite` whose reference latitude, longitude or elevation is too large to represent, such as `1.E400`, and uses the next readable site, as `@ifc-lite/parser` does. It used to report an infinite location.
