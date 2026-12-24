---
"@ifc-lite/mutations": patch
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

A property or quantity set `Q:X` with the member `A` and a set `Q` with the member `X:A` no longer share one value (#14841). Before, an edit, an undo or a deletion of one could change or remove the other, and `Q` could list a quantity of `Q:X`. This holds for every character in a name. Renames that were refused with "the paths share a storage key" now work.

Records in `setOverlay` keep their format and get the mark `ownRows: true`: all their rows belong to the set they name. Saved sessions and journals of earlier versions still open, and their journal decides which set each stored row belongs to. Earlier versions can show, change or lose values of two such sets in a session or journal saved by this version, sometimes without a message. Open such work with this version or a later one.

An imported deletion of a quantity that the view does not show yet is undone with the rows of that view.

A copied element also keeps the data type of a property when a deleted property of another set has the same joined name.

The properties panel marks only the edited one as edited, and the bSDD card offers a member that only the other set has.
