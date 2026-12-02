---
"@ifc-lite/viewer-embed": patch
---

The embed's pre-render theme script sets `data-theme` as well as the theme class, and the static page starts with `data-theme="light"`, so the IFClite design tokens and the viewer's own rules agree from the first paint instead of painting in mixed themes until the app mounts.
