---
"@ifc-lite/drawing-2d": major
---

DXF text keeps a typed `%%` literal and stays within the R12 string limit (#12704).

- Breaking: `DxfWriter.addText` and `exportToDXF` write every `%` in a run of two or more as `%%%`, so the same input gives different DXF. Text that relied on `%%c`, `%%d` or `%%p` to draw Ø, ° or ± now shows the codes; write the symbols themselves.
- Breaking: `decodeDxfText` and `parseDxf` decode TEXT `%%%` to `%`. MTEXT keeps `%%%` as typed, since Autodesk documents it as a TEXT-only code.
- TEXT over the R12 limit of 255 bytes, counted after escaping and encoding, loses its surrounding whitespace, is cut between whole characters and codes if still too long, and is written without its Fit span. A cut logs one warning per document.
