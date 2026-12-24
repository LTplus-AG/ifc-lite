---
"@ifc-lite/viewer": patch
---

The viewer now warns when a file holds several projects in different length or angle units. The 3D view draws the whole file in the units of one project, normally the first, so objects of the others could appear at the wrong size or with wrong arcs and slopes without any notice. The warning compares all projects and names the units found and the one that is used, unless that one cannot be read. It stays until it is dismissed and is also kept in the load report. It covers new loads, models added to a session, files reopened from the browser cache and read-only streaming. A model parsed by a server gets no warning, because the viewer then has no source to read the units from. The drawing itself is unchanged: load the source files side by side, or export them in the same units before merging.
