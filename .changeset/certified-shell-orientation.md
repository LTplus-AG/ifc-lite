---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Models with many solid parts, such as steel structures, load with less work. The check that turns every solid's faces outward now stops early once it has shown that a closed solid is already wound consistently. The geometry is unchanged.
