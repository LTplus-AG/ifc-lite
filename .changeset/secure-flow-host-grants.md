---
'@ifc-lite/cli': minor
'@ifc-lite/flow': patch
'@ifc-lite/flow-nodes': minor
'@ifc-lite/mcp': minor
---

Require independent invocation or digest-bound host grants before Flow documents can read environment secrets or use requested network destinations. Flow content digests now keep a JSON `__proto__` key as data instead of dropping it.

Migration: a graph that declares `secret.read` or `network.fetch` no longer runs on its own declaration. `ifc-lite flow run`/`resume` exit 1 and `flow validate` exits 2 until each request is passed as `--grant secret.read:NAME` / `--grant network.fetch:HOST`. MCP `run_flow` and its checkpoint resume return PERMISSION_DENIED, and `describe_flow` reports the affected nodes unavailable, until the server starts with `--flow-grant DIGEST=CAPABILITY`; compute DIGEST from the reviewed graph with `ifc-lite flow digest <graph> [--input k=v]...` (`@ifc-lite/cli`). A graph or input containing a JSON `__proto__` key gets a new digest, so a checkpoint saved for one before the upgrade will not resume. Grants are exact: a wildcard or hostless `network.fetch` request can no longer be granted, so such graphs must name their hosts. In `@ifc-lite/flow-nodes`, `validateSecretReferences` and `resolveSecretValues` take a required host-grants argument and `usableSecretNames` a required second one.
