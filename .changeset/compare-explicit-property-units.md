---
"@ifc-lite/parser": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

CLI and MCP content comparisons distinguish 2 m from 2 mm and 2 m² while recognising 2000 mm as 2 m. The parser's scaledPropertyValue accepts an extracted property and its source store to include the dimension in comparisons.
