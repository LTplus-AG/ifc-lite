---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Some round faces that end at a sloping edge, as on many door and window handles, now meet the faces beside them instead of leaving a slit (#14983). Only small solids that were open there qualify: all faces plane or cylindrical, each such round face between two straight edges, and no sloping edge at a plane face. The result has to be closed. Where at least one of two faces is drawn anew, nothing of them may touch or cross besides what they share, and a corner that only one of them has keeps 0.25 mm from the other. What two untouched faces did before stays. The 0.25 mm hold in the solid's own size; a mapped item that shrinks it shrinks the distance too. Any other solid is drawn as before. In a solid that qualifies, a round face can lie up to 0.024 mm further from its cylinder than before, where its edges do in the file, and the volume can change. That limit holds before placing; far from the site's zero, the stored precision adds to it. A bar 540 m away comes out 0.219 mm off instead of 0.179 mm.
