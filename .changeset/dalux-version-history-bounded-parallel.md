---
'@ifc-lite/source-dalux': patch
---

Load the version history of a Dalux model faster: the file lists of its version sets are loaded up to four at a time. When Dalux refuses a request or the connection drops, the lists not yet started are loaded one at a time and refused lists are tried again. When a list stays refused, the history reports that at once instead of asking for every other list first.
