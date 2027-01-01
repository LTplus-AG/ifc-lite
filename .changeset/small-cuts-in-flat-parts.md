---
"@ifc-lite/wasm": minor
"@ifc-lite/server-bin": minor
---

Fast loading and the `low` and `lowest` levels now make small `IfcBooleanResult` cuts. Until now every cut was left out whose cutter was shorter than 10 % of the part (the default share), which left holes of up to 99 litres filled. Two kinds are still left out, and only where they do not go through: cuts of up to 2 litres in slender parts such as beams and columns, no more than 4 litres in one part, and recesses of less than a litre in other parts, no more than 3 litres and no more than 0.5 % of one part. In an element whose openings are cut, that is sliced into its material layers, or that has more than one boolean item or mapped items, every cut is made. If its openings are not cut (switched off, or only references) or not known, an element is treated as one without openings.
