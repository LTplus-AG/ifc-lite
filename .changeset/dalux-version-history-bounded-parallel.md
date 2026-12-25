---
'@ifc-lite/source-dalux': patch
---

Load the version history of a Dalux model faster: the file lists of its version sets are requested up to four at a time. When Dalux refuses a request or the connection drops, the rest is loaded one at a time and refused lists are tried again.
