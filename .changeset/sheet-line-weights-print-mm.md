---
"@ifc-lite/viewer": patch
---

Print drawing-sheet lines at their nominal pen width. The sheet SVG, the sheet PDF and the on-screen sheet preview drew every stroke at 30% of its width (a 0.5 mm cut line came out at 0.15 mm); they now use the same millimetre widths as the plain SVG and the to-scale PDF.
