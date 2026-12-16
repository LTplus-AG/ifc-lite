---
"@ifc-lite/viewer": patch
---

Selecting a clash in Isolate or Highlight mode no longer ends up looking like Ghost. When the true overlap volume was solid, focusing the clash ghosted the whole model whatever "On select" mode was chosen. Now Isolate keeps only the clashing pair visible, Highlight leaves the model as it was (an existing tree isolation and hidden elements included), and Ghost behaves as before; in Isolate and Highlight only the pair is drawn see-through so the overlap volume inside it stays visible.
