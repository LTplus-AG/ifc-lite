---
"@ifc-lite/geometry": patch
---

Internal: split `IfcLiteBridge` into an engine base and the parse and export operations. Public methods are unchanged. `IfcLiteBridge` now extends an unexported `IfcLiteBridgeEngine` base, which keeps the handle private and gives subclasses a read-only `protected` `ifcApi` getter plus `protected` `isWasmRuntimeError` and `recordWasmRuntimeTrap`, where they were `private` before.
