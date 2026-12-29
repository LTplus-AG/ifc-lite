---
'@ifc-lite/cli': minor
---

New command `ifc-lite verify-receipt <receipt.json> <model.ifc>`. It checks the Ed25519 signature of a receipt from certify.ifclite.dev and that the receipt is about this exact file. The file stays on your computer. `--pubkey` verifies offline or against the key of your own service.
