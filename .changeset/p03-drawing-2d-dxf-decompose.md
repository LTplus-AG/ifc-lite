---
"@ifc-lite/drawing-2d": patch
---

Decompose `dxf/convert.ts`, `dxf/parser.ts`, and `dxf/writer.ts` below the 400-line module budget by extracting `dxf/convert-helpers.ts`, `dxf/parser-entities.ts`, and `dxf/writer-sanitize.ts`.
