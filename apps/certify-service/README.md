# certify-service

HTTP service that checks an IFC file with the verified [rattle-ifc](../../docker/rattle/) programs and signs the result. It keeps files in memory only, and nothing after the answer. The receipt format is in [certify-receipt](../../packages/certify-receipt/README.md).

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

## Change the key

1. Add the old public key to the retired keys with `notAfter`, and start the service with the new key. Old receipts stay valid.
2. If the old key leaked, set `revokedAt` as well. All its receipts are then refused, because their dates prove nothing.

## Test

`pnpm test` runs without the programs. The end-to-end tests need `RATTLE_BIN_DIR`, and are skipped with a message otherwise. `CERTIFY_AC20` names the AC20 model, and `BSMART_VALIDATOR_CMD` adds the comparison.
