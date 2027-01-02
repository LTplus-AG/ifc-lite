---
"@ifc-lite/drawing-2d": patch
---

SVG export now contains the same lines as DXF export. Before, it left out annotation lines and lines of the `hidden` category. With `showHiddenLines: false`, DXF export now also leaves out lines of the `hidden` category, as SVG does.
