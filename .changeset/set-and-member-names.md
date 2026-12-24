---
"@ifc-lite/mutations": patch
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

A property or quantity set `Q:X` with the member `A` and a set `Q` with the member `X:A` no longer share one value (#14841). Before, an edit, an undo or a deletion of one could change or remove the other, and `Q` could list a quantity of `Q:X`. This holds for every character in a name. Renames that were refused with "the paths share a storage key" now work.

Records in `setOverlay` keep their format and get the mark `ownRows: true`: all their rows belong to the set they name. Saved sessions and journals of earlier versions still open. Earlier versions open new ones too, except a session with edits of both `Q:X.A` and `Q.X:A`, which they refuse with "Duplicate overlay snapshot target." In 4.2.3, undoing the creation or deletion of `Q` in a new session also resets an edit of `Q:X.A` to the value of the file, and the other way round; 5.4.0 can list a quantity of `Q:X` under `Q`, as it does in its own sessions.

A copied element also keeps the data type of a property when a deleted property of another set has the same joined name.

The properties panel marks only the edited one as edited, and the bSDD card offers a member that only the other set has.
