---
"@ifc-lite/export": patch
---

Converting IFC2X3 to IFC4 or IFC4X3 now writes an IfcRelConnectsPortToElement whose element is not an IfcDistributionElement (an IfcBuildingElementProxy, say) as an IfcRelNests from the element to its ports, one per element, with a GlobalId derived from the connection's. IFC4 types that attribute as IfcDistributionElement, so the connection was invalid there. Connections to distribution elements are unchanged. The nesting lists the ports in connection-id order and keeps the lowest-id connection's OwnerHistory, Name and Description; a later connection of the element whose values differ, including one whose port was already claimed by this or another element, is reported as a loss. STEP comments and whitespace outside string literals do not count as a difference.
