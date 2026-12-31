---
"@ifc-lite/mcp": minor
---

Statically register the 46 browser bridge `tab_*` viewer tools (plus `tab_show_ui`) at server startup in `--bridge` mode so MCP clients that do not refresh their tool list after `notifications/tools/list_changed` (such as ChatGPT STDIO) still expose and dispatch them once paired. Calling an unpaired `tab_*` tool returns a `VIEWER_NOT_CONNECTED` error (`Viewer not connected`) until a browser tab connects; paired tool dispatch, permission enforcement, and `notifications/tools/list_changed` notifications are preserved.
