---
"@ifc-lite/export": minor
"@ifc-lite/cli": minor
"@ifc-lite/mcp": minor
"@ifc-lite/viewer": patch
---

Keep a host element and what it hosts together in two more partial exports.

- The visible-only IFCX export now treats openings, projections and surface features as the IFC export does. An isolated element brings them into the file unless they are hidden themselves, and a hidden element no longer leaves them behind.
- The anonymized extract now includes the projections (`IfcRelProjectsElement`) and surface features (`IfcRelAdheresToElement`, IFC4X3) of the selected elements, and the host of a selected feature. Switch them off with `IfcRelProjectsElement: false` and `IfcRelAdheresToElement: false` in `collectRelatedEntities`, with `--no-rel-projects-element` and `--no-rel-adheres-to-element` in `ifc-lite anonymize`, or with `exclude_relationships` in the MCP tool `model_anonymize`. The anonymized export dialog has a switch for each.
