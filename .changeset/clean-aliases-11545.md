---
"@ifc-lite/mcp": minor
---

Breaking: remove the `viewer_show_ui` and `viewer_ui_events` aliases, unlisted since 0.32 and callable through 0.34. Calls now fail as unknown tools in 0.35; use `tab_show_ui` and `tab_ui_events` to control the paired tab.
