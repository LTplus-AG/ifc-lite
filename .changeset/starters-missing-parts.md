---
"create-ifc-lite": patch
---

The browser starters now say when a file's length unit cannot be used, when some shapes did not finish, and when the graphics card refuses to upload the model, instead of showing a picture that silently lacks parts. A refused length unit stops the load of a file above 2 MiB; below that, the engine does not report it yet, and such a file can still show only some of its parts without a message. Skipped shapes still leave the rest of the model on screen, the camera is fitted to what remains, and the status says how many shapes were skipped. If nothing is left, the status says that. A small file that comes back with nothing names an unsupported length unit as a possible reason. The React starter stops a load when its component unmounts, and a second drop during a load is ignored. The two server starters no longer claim that Parquet is "15x smaller", and their READMEs say that the native server is for a local trial and the Docker server is for production.
