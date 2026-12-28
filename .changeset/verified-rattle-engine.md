---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
"@ifc-lite/rattle-linux-x64": minor
---

`ifc-lite validate --verified` checks an IFC file with the formally verified Rattle engine natively on Linux x64, or cross-platform on macOS and Windows via Docker / WSL2 (`--rattle-docker <image>` / `IFC_LITE_RATTLE_DOCKER` running `--network=none --read-only --platform=linux/amd64`). It covers attribute counts, mandatory and derived attributes, sign rules, GlobalId form, `INVERSE`, `UNIQUE`, `IfcShapeModel.WR11`, the single project rule and local placements. With the optional `ifc-where` and `ifc-type` programs it also evaluates 1,403 of 1,404 entity `WHERE` rules of IFC4 and IFC4X3 (651/652 IFC4, 752/752 IFC4X3) and checks every attribute value against its declared type. Each finding carries its byte range, and the report names the file's SHA-256, transport, programs used and the rules outside their coverage. `@ifc-lite/validate/rattle` offers the same engine to Node code alongside `installRattleBinaries`, `verifyRattleManifest`, and `compareWithJsValidator`. Pass `--rattle-verify-sums <SHA256SUMS>` to pin and verify binaries before execution, install the optional `@ifc-lite/rattle-linux-x64` package, or use `--rattle-bin` / `IFC_LITE_RATTLE_BIN` / `~/.cache/ifc-lite/rattle-bin`.
