---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
---

`ifc-lite validate --verified` checks an IFC file with the formally verified Rattle engine on Linux x64. It covers attribute counts, mandatory and derived attributes, sign rules, GlobalId form, `INVERSE`, `UNIQUE`, `IfcShapeModel.WR11`, the single project rule and local placements. With the optional `ifc-where` and `ifc-type` programs it also evaluates 1,271 compiled entity `WHERE` rules of IFC4 and IFC4X3 and checks every attribute value against its declared type. Each finding carries its byte range, and the report names the file's SHA-256, the programs used and the rules outside their coverage. `@ifc-lite/validate/rattle` offers the same engine to Node code, plus a comparison with the TypeScript validator. The programs are not bundled: pass `--rattle-bin` or set `IFC_LITE_RATTLE_BIN`.
