---
'@ifc-lite/mcp': minor
---

`bcf_publication_check` no longer reads a `token_env` secret on the caller's say-so. The caller's `secret.read:NAME` in `capabilities` is now only a request; the server reads the variable only if it was started with `--bcf-grant secret.read:NAME` (or `ServerConfig.bcfPublicationGrants`).

Migration: a `token_env` check returns PERMISSION_DENIED until the operator adds `--bcf-grant secret.read:NAME` for each token variable the tool may read.
