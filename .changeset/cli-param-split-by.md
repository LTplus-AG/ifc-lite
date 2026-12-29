---
"@ifc-lite/cli": minor
---

`ifc-lite param import-etim --split-by` writes a catalogue as several data packages of one family, one for each value of an input of the definition or of an ETIM feature that the maker names. `--part EV000460=stainless-steel` names the part of a value; a value that cannot stand in the id of a package and has no name refuses its row. With `--previous`, the packages of the last release, a row that would move to another part is refused. A product with more changes than the report can list is now refused alone, and the others are written.
