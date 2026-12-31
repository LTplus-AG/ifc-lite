---
"@ifc-lite/validate": patch
"@ifc-lite/cli": patch
---

`validate --verified` ends at once when Docker or one of the verified programs cannot be started. It printed its error before, but then kept running until the ten-minute time limit. A custom `DockerSpawnFn` no longer receives `timeout` and `killSignal`: the transport stops the program itself.
