---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/georef-check": minor
"@ifc-lite/viewer": patch
---

A plan on a drawing sheet now prints its north arrow turned to the model's IfcGeometricRepresentationContext TrueNorth, in the on-screen preview and in the exported SVG/PDF alike (AC20-FZK-Haus, TrueNorth (0.766, 0.643), prints 50 degrees clockwise instead of 0). A model without TrueNorth still prints 0, sections and elevations keep the stored arrow, and manual rotations are kept. To set an explicit zero with `drawing.replaceSheet`, set `rotationManual: true`. The automatic arrow uses the heading captured when the plan was generated. `northArrowRotationFromTrueNorth` and `resolveNorthArrow` are new in `@ifc-lite/drawing-2d`, `readModelTrueNorth` in `@ifc-lite/georef-check`, and `NorthArrowConfig` gains an optional `rotationManual`.

The sheet's title block now states the project, the date and the drawing without the user typing them (#12572): Project is the IfcProject name (else LongName), Date is today, and Drawing Title names the storey of a plan (Erdgeschoss; "Floor Plan" when no storey is found) and reads "Section" on any other cut. The preview, editor and exported SVG/PDF use the same Project, Date and Drawing Title values. An empty project name prints as blank. `TitleBlockField` gains an optional `manual` flag to preserve edits to auto-filled fields. Existing text in an auto-filled field also counts as typed. When the drawing is clamped to fit, the preview and export show the placed scale ratio while the editor can still show the entered scale. Auto values follow the drawing, so switching from a plan to a section re-titles an auto Drawing Title. A saved sheet whose Drawing Title still holds the old untouched default "Section" is upgraded to the auto title when restored; any other text in that field is kept. A plan is titled from the visible models' storeys only.

Restoring an older sheet preserves blank editable auto-filled fields because the saved data cannot tell whether they were deliberately cleared. New sheets still fill Project and Date automatically.
