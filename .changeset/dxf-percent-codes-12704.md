---
"@ifc-lite/drawing-2d": minor
---

DXF export writes a typed `%%` literally, as `%%%` per percent sign, so CAD no longer reads `50%%c` as `50Ø`. The DXF parser decodes `%%%` back to `%` in TEXT; MTEXT keeps `%%%` as typed, as AutoCAD shows it. TEXT longer than the R12 limit of 255 bytes, counted after escaping and encoding, loses its surrounding whitespace, is cut between whole characters and codes if still too long, and is written without its Fit span; a cut logs one warning per document (#12704).

This is a minor bump because `DxfWriter.addText` and `exportToDXF` change their output for the same input: text that relied on `%%c`, `%%d` or `%%p` to draw Ø, ° or ± now shows the codes. Write the symbols themselves.
