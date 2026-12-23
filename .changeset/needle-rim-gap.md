---
"@ifc-lite/wasm": patch
---

A long steel member that is cut, for example square to its length, no longer loses a narrow triangle that both neighbouring faces still need, which used to leave a hole along the member. The triangle only comes back where the neighbouring faces store its corners exactly alike. Where they differ by a rounding step, the hole stays as before (#14824). It also stays where the triangle is lower than about 0.03 mm, or more than 100,000 times as long as its shortest edge, because a later cleanup may remove such a triangle again.
