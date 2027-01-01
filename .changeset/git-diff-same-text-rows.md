---
"@ifc-lite/cli": patch
---

`git-diff` lists every changed property and says how its two sides differ. An empty text against no value, `true` against the text `'true'`, or the text `'2'` against the number 2 counted as a change before, but had no row. Two units with one name and different sizes now show the value in SI. A quantity whose unit cannot be read shows the number from the file instead of `NaN -> NaN`, and is listed only when it changed. In `--json`, `from` and `to` stay `null` there, and the new fields `fromText` and `toText` have the number.
