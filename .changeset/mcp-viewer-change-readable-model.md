---
"@ifc-lite/mcp": minor
---

`viewer_close`, `viewer_set_section`, `viewer_clear_section` and `viewer_color_by_storey` leave the viewer as it is when it shows a model the token may not read.

**For callers with `modelIds`:** in that case the four tools change nothing and answer like `viewer_status`, with `{ open: true, modelId: null, selection: [] }`. They changed or closed the viewer before.
