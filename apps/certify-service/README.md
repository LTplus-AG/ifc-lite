# certify-service

HTTP service that checks an IFC file with the verified [rattle-ifc](../../docker/rattle/) programs and signs the result. It reads files in memory and saves neither the file nor the result. The system it runs on may put parts of that memory on its disk. Only the optional comparison writes the file to a temporary folder, and deletes it afterwards. The receipt format is in [certify-receipt](../../packages/certify-receipt/README.md).

| Request | Answer |
|---|---|
| `POST /api/certify` with the file as body | `{ receipt }`. With `?format=receipt` the receipt alone, with `?format=pdf` a PDF |
| `POST /api/certify?compare=buildingsmart` | Also `comparison`: the findings of IfcOpenShell, paired by rule and instance. Never signed |
| `POST /api/certificate.pdf` with a receipt as body | The PDF. Only for receipts signed by this service |
| `GET /.well-known/ifc-certify-keys.json` | The public keys |
| `GET /api/scoreboard` | The data of the public scoreboard |
| `GET /api/health` | Release, key id and limits |

## Run

```bash
openssl genpkey -algorithm ed25519 -out key.pem
RATTLE_BIN_DIR=/path/to/release CERTIFY_SIGNING_KEY_PEM="$(cat key.pem)" pnpm --filter @ifc-lite/certify-service start
```

`RATTLE_BIN_DIR` holds the programs, the rule tables and `SHA256SUMS` of the pinned release. The service refuses another release, and compares the hashes again before every check. Build the image with `docker build --platform=linux/amd64 -f apps/certify-service/Dockerfile .` from the repository root.

| Variable | Default | Meaning |
|---|---|---|
| `CERTIFY_SIGNING_KEY_PEM` | temporary key | PKCS#8 PEM. Required when `NODE_ENV=production` |
| `CERTIFY_ISSUER` | `https://certify.ifclite.dev` | Origin named in receipts |
| `CERTIFY_RETIRED_KEYS_FILE` | none | Key set of earlier keys, still published |
| `RATTLE_IFC_COMMIT`, `RATTLE_MANIFEST_SHA256` | the pinned release | Set both to use another release |
| `MAX_UPLOAD_BYTES` | 52428800 | The upload stops at this size |
| `MAX_RECEIPT_FINDINGS` | 5000 | Findings listed in a receipt. The total is always given |
| `PROGRAM_TIMEOUT_MS` | 60000 | For each program |
| `MAX_CONCURRENT_CHECKS`, `MAX_QUEUED_CHECKS` | 2, 6 | More requests get status 503 |
| `RATE_LIMIT_REQUESTS`, `RATE_LIMIT_WINDOW_MS` | 20, 60000 | For each client address |
| `TRUST_PROXY_HOPS` | 0 | Reverse proxies in front. Behind a proxy, 0 makes all clients share one limit |
| `ALLOWED_ORIGINS` | both sites | Origins for CORS, separated by commas |
| `BSMART_VALIDATOR_CMD` | off | For example `python -m ifcopenshell.validate --rules --json` |
| `BSMART_TIMEOUT_MS`, `BSMART_MEMORY_MIB` | 60000, 2048 | Limits of that validator |
| `CERTIFY_TMPDIR` | system default | For the comparison, which needs a file. Use a tmpfs |
| `SCOREBOARD_PATH`, `HOST`, `PORT` | site data, `0.0.0.0`, 3006 | |

## Deploy

[DEPLOY.md](DEPLOY.md) has the steps for `certify-api.ifclite.dev` and both sites. The files for Fly.io and Docker Compose, and the key generator, are in [deploy/](deploy/).

## Publish the image

The workflow [rattle-containers.yml](../../.github/workflows/rattle-containers.yml) builds and tests the verified-programs image, and can push it to GHCR:

- `ghcr.io/ltplus-ag/ifc-lite-rattle`, the verified programs

The certify-service image itself is built with `docker build --platform=linux/amd64 -f apps/certify-service/Dockerfile .` and checks `PINNED_RELEASE` in [config.ts](src/config.ts) unless `RATTLE_IFC_COMMIT` and `RATTLE_MANIFEST_SHA256` are set.

To start the workflow by hand, open Actions > Rattle containers > Run workflow, or:

```bash
gh workflow run rattle-containers.yml \
  -f rattle_release_url=https://github.com/LTplus-AG/ifc-rattle/releases/download/v0.3.0/rattle-ifc-linux-x86_64.tar.gz \
  -f rattle_tarball_sha256=01a39a226922935abf245fe7a0c1026e935ba9ab59d1d41e723222044a06422d \
  -f image_tag=v0.3.0 \
  -f publish=true
```

Without `publish=true` it is a dry run: the image is built and tested, and nothing is pushed. A manual run can publish only from `main` or a `rattle-v*` tag, and never moves `latest`. The URL must be public.

To publish a release, including `latest`:

1. For a new rattle-ifc release, update [the tarball checksum](../../docker/rattle/rattle-ifc-linux-x86_64.tar.gz.sha256) and the workflow's pinned `SHA256SUMS` digest, and merge that. The workflow stops when the tarball or its `SHA256SUMS` does not match.
2. Create a draft GitHub release for the new tag `rattle-v1.0.0`, attach `rattle-ifc-linux-x86_64.tar.gz`, clear "Set as the latest release", and publish it. Publishing creates the tag and starts the workflow with the file in place (stripping `rattle-v` so the published image tag is `1.0.0`). A prerelease tag such as `rattle-v1.0.0-rc.1` does not move `latest`.

A new GHCR package is private until an administrator makes it public in the package settings. Published images have a provenance attestation (for the automated `rattle-v1.0.0` release tag in step 2; a manual `workflow_dispatch` run publishes under the `image_tag` passed to it, for example `v0.3.0`):

```bash
gh attestation verify oci://ghcr.io/ltplus-ag/ifc-lite-rattle:1.0.0 --repo LTplus-AG/ifc-lite
```

## Change the key

1. Add the old public key to the retired keys with `notAfter`, and start the service with the new key. Old receipts stay valid.
2. If the old key leaked, set `revokedAt` as well. All its receipts are then refused, because their dates prove nothing.

## Test

`pnpm test` runs without the programs. The end-to-end tests need `RATTLE_BIN_DIR`, and are skipped with a message otherwise. `CERTIFY_AC20` names the AC20 model, and `BSMART_VALIDATOR_CMD` adds the comparison.
