---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
---

`validate --verified` reads the strings in the file header. The verified programs do not, so a malformed string there gave `0` before. Now it is an open check (`STEP header strings`) with its record, its bytes and its text, and the file gives exit code `2`. The check also stays open when the end of the header is not found.

In the header, a character that is written directly in UTF-8 is a note (`headerNote`) that leaves the file valid. With level `4;1` to `4;3` in `FILE_DESCRIPTION`, it is accepted there without a note.

A string in the DATA section whose only fault is a line break, a tab or another control character other than a zero byte is no longer reported as an error. It is an open check (`STEP strings`), and the file gives exit code `2` unless it has another error.

For IFC4 and IFC4X3, `attestation.notCovered` now names each type, rule and limit that the verified programs do not check, such as the 255 characters of `IfcLabel`, instead of whole rule families.
