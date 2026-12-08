---
"@ifc-lite/wasm": patch
---

An `IfcSurfaceCurveSweptAreaSolid` or `IfcFixedReferenceSweptAreaSolid` with `StartParam 0., EndParam 1.` on an `IfcPolyline` of more than one segment now sweeps the whole directrix instead of its first segment. BlenderBIM and the NIST CIS/2 translator write that range for a whole outline, and IfcOpenShell draws the whole curve. Other ranges keep the polyline's own parametrisation, and `IfcSweptDiskSolid` is unchanged.
