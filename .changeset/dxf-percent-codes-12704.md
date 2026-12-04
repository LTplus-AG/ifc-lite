---
"@ifc-lite/drawing-2d": patch
---

DXF export writes a typed `%%` literally, as `%%%` per percent sign, so CAD no longer reads `50%%c` as `50Ø`. Text that relied on `%%c`, `%%d` or `%%p` to draw Ø, ° or ± now shows the codes; use the symbols themselves. The DXF parser decodes `%%%` back to `%` (#12704).
