---
"@ifc-lite/mutations": patch
---

After `prepareMutationViewMerge`, one undo step reverts a whole compound edit of the second view, and an undo no longer drops edits that the other view made to the same element. A merge now throws if a compound edit of the second view overlaps an edit of the preferred view, because it could no longer be undone as one step, or if undoing a compound edit of the preferred view would overwrite an edit of the second view. A merge also throws if undoing a compound edit would bring back an edit that conflicts with the other view, such as the deletion of an element that the other view edited. Undo puts earlier journal rows back by time among the rows of the other view. Merging the same view again works.
