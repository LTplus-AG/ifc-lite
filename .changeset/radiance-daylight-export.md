---
"@ifc-lite/export": minor
"@ifc-lite/sdk": minor
"@ifc-lite/cli": minor
"@ifc-lite/mcp": minor
---

Add Radiance daylight simulation export (`.rad` materials and geometry, CIE clear/overcast/uniform `sky.rad`, per-`IfcSpace` `.pts` workplane sensor grids, and `scene.rif` bundled as a ZIP or directory) across `@ifc-lite/export`, `@ifc-lite/sdk` (`bim.export.radiance`), `@ifc-lite/cli` (`--format radiance`), `@ifc-lite/mcp` (`export_radiance`), and the viewer Energy Model export dialog. Also log in-app edit-baking warnings for HBJSON and DFJSON exports on the CLI backend.
