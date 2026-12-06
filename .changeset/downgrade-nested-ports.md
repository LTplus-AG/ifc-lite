---
"@ifc-lite/export": patch
---

Converting an IFC4 model to IFC2X3 now connects each distribution port nested under an element to it with an IfcRelConnectsPortToElement, so the port has the container IFC2X3 requires.
