---
"@ifc-lite/export": patch
---

Converting an IFC4 model to IFC2X3 now connects each distribution port nested under an element to it with an IfcRelConnectsPortToElement, removes converted ports from the source IfcRelNests (preserving any remaining IFC2X3-valid members), and omits emptied nestings.
