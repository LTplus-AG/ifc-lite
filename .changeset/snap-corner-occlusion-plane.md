---
"@ifc-lite/renderer": patch
---

The screen-corner snap no longer offers corners behind a wall thinner than its
depth slack, and no longer rejects corners of the floor under the cursor at a
flat viewing angle. The plane of the surface under the cursor gives a second
verdict next to the depth along the cursor ray; where the two disagree, a ray
through the candidate decides (at most four per pick, nearest candidates
first). Without a clear answer from such a ray the previous depth rule stands.
