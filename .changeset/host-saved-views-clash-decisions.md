---
"@ifc-lite/clash": minor
"@ifc-lite/viewer": minor
---

Saved views and clash decisions for a host that embeds the viewer. A clash review can now be marked `ignored` beside open, resolved and accepted (`ClashReviewStatus`, `CLASH_REVIEW_STATUSES`, the run document schema and its validator; it aggregates as the most settled status and exports to BCF as Closed). In the viewer, the host configuration's `open.view` names a saved view (camera, visible models, hidden and isolated elements, section planes) shown once the configured models have loaded; `ViewerHandle.applyView` and `captureView` apply and read one in the same shape, and while a host listens with `onViewSaved` the View tab offers "Save view", which hands it the current view. `onClashRunComplete` takes `delivery: 'on-submit'`, so a run reaches the host only when the user chooses "Submit to host" in the clash panel; `onClashDecision` hands the host each review decision with the findings of the run document it received, and `applyClashDecisions` shows the decisions a host stored without echoing them.
