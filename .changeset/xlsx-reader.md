---
"@ifc-lite/export": minor
---

Add a bounded OOXML `.xlsx` workbook reader (`readXlsxWorkbook`, `selectXlsxHeaderRow`, `deduplicateXlsxHeaders`, `XlsxReadError`, and the limits for rows, columns, cells, empty cells, and text) supporting sheet visibility metadata, shared/rich strings, dates, number formats, cell indentation, merged cells, and header-row selection while refusing invalid archives, broken XML, missing parts, contradictory cells, unknown cell and number formats, invalid dates, and files over the configured limits. Rows and cells without content have their own limit (`maxEmptyCells`). `escapeXlsxCellText` keeps text such as `_x0041_` literal in a cell you write.
