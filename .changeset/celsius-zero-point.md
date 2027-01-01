---
"@ifc-lite/parser": minor
"@ifc-lite/rules": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
"@ifc-lite/ids": patch
"@ifc-lite/export": patch
---

Temperatures in degrees Celsius are now compared in kelvin with their zero point. 20 °C and 293.15 K count as the same temperature in the model comparison of the viewer, the CLI and the MCP server, and 20 °C no longer counts as 20 K. The same holds for rules that compare in SI, for rules that compare two temperatures, and for a temperature limit written to IDS, also in degrees Fahrenheit. Degrees Celsius with an SI prefix get their zero point too, also in IDS checks, in the IFC5 export and in the display units of the viewer. Values per degree, such as a thermal transmittance, are unchanged.
