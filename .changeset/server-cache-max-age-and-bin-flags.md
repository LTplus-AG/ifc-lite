---
"@ifc-lite/server-bin": major
"create-ifc-lite": patch
---

**Breaking:**

- `ifc-lite-server` now exits with code 2 on an unknown flag, a stray positional argument, a flag with no value, or an unknown command. These used to be ignored and the server started anyway, so a start script that passes such arguments now fails. Remove the argument, or replace it with a flag the server reads (see below).
- Cache expiry is now on by default. `CACHE_MAX_AGE_DAYS` defaults to 7, and that default is now applied: on upgrade, entries written more than 7 days ago become misses and are deleted by the first sweep at startup. Set `CACHE_MAX_AGE_DAYS=0` to keep the old keep-forever behaviour.

`CACHE_MAX_AGE_DAYS` now does what it says. The server used to parse it and never apply it, so its disk cache grew without bound. A cache entry written more than that many days ago (default 7) is now a miss on every read path, so the parse that needs it writes a fresh entry, and a sweep at startup and then hourly deletes expired entries and reclaims their content, keeping any blob a younger entry still shares. `CACHE_MAX_AGE_DAYS=0` keeps entries until they are deleted.

`ifc-lite-server start` now honours its flags. The server binary reads only environment variables, so flags such as `--port 3001` used to be passed to it and silently ignored. Each server variable is now accepted as a flag named after it in kebab case (`--port` sets `PORT`, `--cache-max-age-days` sets `CACHE_MAX_AGE_DAYS`, `--ifc-mem-budget-mb` sets `IFC_MEM_BUDGET_MB`); a flag overrides the same variable in the environment. An unknown flag or stray argument is now an error (exit code 2) instead of being dropped, and the bearer token stays environment-only. `runBinary(args, { env })` takes the server's environment; `args` still go to the binary verbatim. The `create-ifc-lite` native-server template documents both forms.
