---
"@ifc-lite/ifcx": major
"@ifc-lite/viewer": patch
---

The derived record of a parametric occurrence is checked when an IFCX file is read. A record of language `ifcx-param/1.0` with a wrong or unknown member is reported as `invalid` with code `invalidStamp`, and one that lacks a member, or whose definition declares ports it does not have, as `unverified`. A member of a later release, such as `cuts`, is unknown in a record of this language. Its stored ports are compared with their digest, also when the file does not hold the definition: a fault is reported as `invalid` with code `portShape` or `portDigest`, beside the status of the occurrence, and does not stop an evaluation. `ParamDiagnostic` has a new optional `pointer` that names the member at fault.

Files baked with ifcx-param 0.4.0 store ports without a digest. They still open with the same geometry, and report `portDigest` until they are baked again. The viewer writes these reports to the console only.

**For callers of `@ifc-lite/ifcx`:** an occurrence whose record of language `ifcx-param/1.0` has a wrong or unknown member, apart from its ports, is no longer evaluated, also when its inputs have changed. It reports `invalid`, and its stored geometry stays. `onParamDiagnostic` can now be called twice for one occurrence, once for its status and once for its stored ports. It was called at most once before.
