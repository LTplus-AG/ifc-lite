# @ifc-lite/extensions

Extension manifest, capability grammar, and slot registry for IFClite's
user-customization system. You normally don't install this yourself: extension
authors write `manifest.json` and package it in an `.iflx` bundle, and script
authors use [`@ifc-lite/sdk`](https://www.npmjs.com/package/@ifc-lite/sdk).
Install this package to validate manifests, pack bundles or implement a host.

This package implements the **non-UI** half of the design described in
[docs/architecture/ai-customization/](https://github.com/LTplus-AG/ifc-lite/tree/main/docs/architecture/ai-customization).
It is host-agnostic — the same code is consumed by the browser viewer
and the CLI.

## Installation

```bash
npm install @ifc-lite/extensions
```

## What's here

- **Manifest** — typed schema + hand-rolled validator producing
  structured `{ path, code, message, hint? }` errors.
- **Capability grammar** — parser + matcher + risk-badge computation
  + set-diff helpers. The OCAP capability vocabulary that gates every
  bridge call.
- **Slot registry** — in-memory pub/sub for contribution points. The
  host subscribes; the loader registers extensions; the registry
  composes contributions.
- **`when` clause language** — small expression grammar (boolean ops,
  comparisons, dotted identifiers, literals) the host evaluates to
  show/hide contributions.
- **Bundle layout** — walker that reads a directory or a `.iflx`
  archive into an in-memory `Bundle` value. Verifies referenced
  files exist.
- **Manifest migrations** — chain scaffold for forward-compatibility
  with future manifest versions.

## Also included (re-exported from the package root)

- **Storage, host, audit** - IndexedDB storage, host loader, runtime
  activation, sandbox wiring, audit log, viewer-side slot binding.
- **Widget + authoring** - Widget DSL renderer, AI authoring pipeline,
  repair loop.
- **Flavor** - Flavor data model, export/import, three-way merge.
- **Log, miner, inference** - Action log, pattern miner, prompt overlay,
  SDK-update repair.
- **Signing** - `signBundle` / `verifyBundle` over a canonical content
  hash (`canonicalContentHash`), plus key export helpers.
- **Authority** - layer charters (`parseCharter`, `findGoverningRule`)
  that decide which rule governs an attribute edit.
- **Dry run** - a tightened sandbox profile for running a candidate bundle
  against its declared tests during authoring.
- **Validation and tests** - `validateCode` walks entry source for forbidden
  patterns and `crossReferenceBundle` checks a bundle's internal references;
  `runBundleTests` runs a manifest's declared `tests` in the sandbox;
  `buildSyntheticBim` builds synthetic fixture models; `runAuthoringBenchmark`
  is the authoring success-rate harness over curated prompts.

Narrower entry points: `@ifc-lite/extensions/node` (Node-only
`loadBundleFromDirectory`, which reads a bundle directory; `.iflx` archives
are read with `unpackBundle` / `unpackBundleWithSignature` from the package
root, in any environment), `@ifc-lite/extensions/capability`,
`@ifc-lite/extensions/authority`, `@ifc-lite/extensions/when` and
`@ifc-lite/extensions/bundle`.

## Usage

```ts
import {
  validateManifest,
  parseCapability,
  matchCapability,
  computeRisk,
  diffCapabilities,
  parseWhen,
  evaluateWhen,
  SlotRegistry,
} from '@ifc-lite/extensions';
// The directory bundle loader is Node-only:
import { loadBundleFromDirectory } from '@ifc-lite/extensions/node';

// Validate a manifest
const manifestResponse = await fetch('/my-extension/manifest.json');
if (!manifestResponse.ok) throw new Error(manifestResponse.statusText);
const manifestJson: unknown = await manifestResponse.json();
const result = validateManifest(manifestJson);
if (result.ok === true) {
  console.log(result.value.id);
} else {
  for (const err of result.errors) {
    console.error(`${err.path}: ${err.message}`);
  }
}
```

## Stable diagnostic identifiers

Risk and SDK compatibility results expose machine-readable identifiers alongside
their English diagnostics. `CapabilityRisk.capabilityId` identifies the
capability catalogue entry, while `CapabilityRisk.reasonCode` explains why its
risk tier was selected. `CompatibilityResult.reasonCode` identifies the SDK
range outcome. Consumers should branch, localize, and aggregate on these codes,
not on `description` or `reason`, whose English wording is intended for logs and
non-localized output. The public TypeScript unions define the supported values.

## Docs

- [Extensions Guide](https://ifclite.dev/docs/guide/extensions/) and [Extension Authoring](https://ifclite.dev/docs/guide/extension-authoring/)
- Design references: [01-extension-model.md](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/architecture/ai-customization/01-extension-model.md), [02-security.md](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/architecture/ai-customization/02-security.md), [03-ui-surface.md](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/architecture/ai-customization/03-ui-surface.md)

Licensed under MPL-2.0.
