---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Mitred steel no longer keeps a loose sheet of its flange when the cutting solid is a hair slimmer than the section, as ArchiCAD exports it. The change shows wherever every cut is made: in the viewer's exact geometry mode, and by default on the server, in command line exports and in engine calls. The viewer's default setting, `setSkipSmallCuts(true)` and the two lowest tessellation levels skip cuts smaller than a tenth of their element, so most of these joints look there as before.
