---
"@ifc-lite/lists": minor
---

Classification columns and conditions can now read a single classification system. Set `psetName` on a `classification` column or condition to the system name (matched as a whole name, ignoring case). When `psetName` is empty or absent, every system is read, as before. An element classified in Uniclass and eBKP-H can therefore show one column per system, and a filter can match codes from one system only. Lists saved without a system read exactly as they did.
