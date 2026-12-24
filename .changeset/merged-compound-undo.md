---
"@ifc-lite/mutations": patch
---

After `prepareMutationViewMerge`, one undo step reverts a whole compound edit of the second view, and an undo no longer drops edits that the other view made to the same element. A merge now throws if a compound edit of the second view overlaps an edit of the preferred view, because it could no longer be undone as one step, or if undoing a compound edit of the preferred view would overwrite an edit of the second view.
