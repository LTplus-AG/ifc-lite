---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Draw Z sections as the schema's figure shows them. They came out mirrored and too wide, without their radii, and the flanges touched the web only along a line. Now the top flange points to the left, the flange width is measured to the far side of the web, and the fillet and edge radii are drawn. The loader reports and skips Z sections if the flange does not extend past the web or its thickness reaches half the depth.
