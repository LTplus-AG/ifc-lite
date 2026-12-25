---
"@ifc-lite/viewer": patch
---

A model that the browser reopened from its stored copy now turns and moves as a whole. Before, a new or saved heading, a two-point align, an imported placement and a second georeferenced model were refused for it or left it in its old place. The viewer now reads the model's shapes into memory first, with progress and Cancel. If that fails or is cancelled, nothing changes and a message says why. The same goes for a model whose shapes will probably not fit into memory. If the tab was lost while a saved position was being applied, the model opens without it and a notice offers to apply it. Exports, clash detection, the solar study, the world view, report pictures, schedules, boxes and the spatial index of such a model no longer refuse or leave it out: they give it where it stands now (#14787).
