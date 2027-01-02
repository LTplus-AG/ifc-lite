# @ifc-lite/certify-receipt

Signs and verifies `ifc-certify-receipt/v1`: a JSON document that says which verified programs checked which IFC file, and what they found. No dependencies. This package is private; `ifc-lite verify-receipt` contains a copy.

```ts
import { parsePublicKeys, TRUSTED_ISSUERS, verifyReceipt } from '@ifc-lite/certify-receipt/browser'; // or /node

const result = await verifyReceipt(receipt, { keys: parsePublicKeys(keySetText), model: fileBytes, issuers: TRUSTED_ISSUERS });
result.ok;    // true only if every step is ok, including the hash of the file
result.steps; // { format, issuer, key, signature, model }
```

`/node` adds `loadSigningKey`, `generateSigningKey`, `signReceipt` and `keySet`. Both verifiers share the rules for a receipt; one uses Node's `crypto`, the other WebCrypto. The browser needs Ed25519 in WebCrypto, and throws `Ed25519UnavailableError` without it.

## What a receipt says

`src/types.ts` describes every field. Three of them are easy to misread:

- `verdict` is `pass` only if every check ran to the end. `incomplete` and `unsupported` are not passes.
- `coverage.skippedRules` and `coverage.outOfScope` list what was not checked.
- `model.headerViewDefinition` repeats a claim of the file. Nothing checks it.

## Signature

1. Take the whole receipt without `signature.value`. `signature.alg` and `signature.keyId` stay in.
2. Write it in the canonical form of RFC 8785, as UTF-8.
3. Sign the bytes with Ed25519 (RFC 8032). `signature.value` is base64url without padding.

`keyId` is the RFC 7638 thumbprint of the public key. The receipt belongs to a file if `model.sha256` is the SHA-256 of its bytes.

## Keys

The issuer publishes `/.well-known/ifc-certify-keys.json`:

```json
{
  "format": "ifc-certify-keys/v1",
  "issuer": "https://certify.ifclite.dev",
  "keys": [{ "kty": "OKP", "crv": "Ed25519", "x": "…", "kid": "…", "alg": "EdDSA", "use": "sig", "notBefore": "2026-12-28T00:00:00Z" }]
}
```

A receipt issued outside `notBefore` and `notAfter` is refused. A key with `revokedAt` is refused for every receipt. `certify.ifclite.dev` and `certify.ifclite.com` are two names of one issuer.
