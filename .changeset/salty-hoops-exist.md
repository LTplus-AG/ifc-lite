---
"@ifc-lite/charts": minor
---

Expose `@ifc-lite/charts/render` for chart rendering (`buildEChartsOption`, `DEFAULT_THEME`, `renderChartSvg`, `registerEChartsModules`), allowing bundlers that tree-shake unused root re-exports (via `"sideEffects": false`) or consumers importing only `/render` dynamically to defer loading ECharts until chart rendering is needed.
