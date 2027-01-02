# Authoring Extensions

You can build extensions two ways: by hand with the CLI, or by asking the AI assistant in the chat panel. Both produce the same `.iflx` bundle format. This guide covers the hand-authoring side; the AI authoring loop is the same pipeline driven through chat.

## Quick start

Run these commands from the parent directory. Choose a new directory name
if `my-tool` already exists and a new output filename if `my-tool.iflx`
already exists.

```bash
npx @ifc-lite/cli ext init my-tool
npx @ifc-lite/cli ext validate my-tool
npx @ifc-lite/cli ext test my-tool
npx @ifc-lite/cli ext pack my-tool --out my-tool.iflx
```

The scaffold contains `manifest.json`, `README.md` and
`src/commands/hello.js`. Directory validation checks the manifest and
referenced files. The test runs the starter command and checks that it
returns `hello`. Expect **1 passed, 0 failed**. Packing writes
`my-tool.iflx` next to the directory.

[Import the bundle in the viewer](extensions.md#install-a-iflx-file).
Look for `com.example.my-tool` under **Installed** and search for
**Hello from starter** in the Command Palette. The command returns a
string without displaying a notification. Use **Run tests** on the
enabled extension to check the greeting.

## The manifest

For a command that works on a loaded model, create a separate
`fire-rating` directory. Save the following as `fire-rating/manifest.json`
and the [handler below](#writing-entry-code) as
`fire-rating/src/commands/check.js`. The command ID must match in
`contributes.commands`, the toolbar button and `entry.commands`.

```json
{
  "manifestVersion": 1,
  "id": "com.example.fire-rating-check",
  "name": "Fire Rating Check",
  "description": "Highlights walls missing Pset_WallCommon.FireRating.",
  "version": "1.0.0",
  "engines": { "ifcLiteSdk": ">=2.0.0" },
  "capabilities": [
    "model.read",
    "viewer.colorize"
  ],
  "activation": ["onCommand:ext.fire-rating.check"],
  "contributes": {
    "commands": [
      {
        "id": "ext.fire-rating.check",
        "title": "Check fire ratings",
        "paletteCategory": "Compliance",
        "icon": "shield"
      }
    ],
    "toolbar": [
      {
        "command": "ext.fire-rating.check",
        "slot": "toolbar.right"
      }
    ]
  },
  "entry": {
    "commands": {
      "ext.fire-rating.check": "src/commands/check.js"
    }
  }
}
```

### Required fields

| Field | Purpose |
|-------|---------|
| `manifestVersion` | Schema version (currently `1`). New contribution types are added without a bump: a host ignores `contributes` keys it does not know, so a bundle using a newer contribution still loads, minus that contribution, in an older viewer. |
| `id` | Stable reverse-DNS identifier, lowercase, dot/underscore/hyphen-separated. |
| `name` | Display name shown in the Extensions panel and Command Palette. |
| `description` | One-paragraph explanation. |
| `version` | Semver string. |
| `engines.ifcLiteSdk` | SDK range your bundle works against (`>=2.0.0`, `^2.1`, `~2.0.3`, etc.). |
| `capabilities` | Array of capability strings (see [Capabilities](#capabilities)). |
| `activation` | When the host should activate your bundle. Allowed forms: `onStartup`, `onModelLoad`, `onCommand:<id>`, `onLens:<id>`, `onExporter:<id>`, `onIdsValidator:<id>`, `onSchema:<v>`, `onSlot:<id>`. |
| `entry` | Handler paths. Use `entry.commands` to map each command ID to its JS file. |

`contributes` is optional for the manifest as a whole. To make a command
runnable, include it in both `contributes.commands` and `entry.commands`.

### Contribution slots

`contributes` is where the UI shows up. Each slot type:

| Slot | What it does |
|------|--------------|
| `commands` | Available in the Command Palette and dispatchable from other slots. |
| `toolbar` | Use `toolbar.right` for a visible button. The viewer accepts `toolbar.left` and `toolbar.center` but leaves them unavailable. |
| `dock` | Tabbed panels in `dock.left` / `dock.right` / `dock.bottom`. |
| `contextMenu` | Use `contextMenu.entity` or `contextMenu.canvas`. The tree placement is unavailable. |
| `keybindings` | Keyboard shortcuts bound to a command. |
| `lenses` | The viewer currently marks the lens library placement unavailable. |
| `exporters` | Custom export formats added to the export menu, the ribbon's Export group and the command palette. The file is named after the active model. |
| `idsValidators` | Reserved custom IDS validator contribution. The viewer currently marks this placement unavailable. |
| `statusBar` | Both `statusBar.left` and `statusBar.right` are currently unavailable. |
| `flows` | `.flow.json` graphs shipped with the bundle, listed in the viewer's Flow panel (since #5167 Phase 4.2). Older viewers skip this key and load the rest of the extension. |

#### Checking an IFC model against IDS

A viewer extension command with the `model.read` grant can call
`await ctx.bim.ids.validate(idsXml)` with IDS XML text generated or supplied by
the command. The check uses the active model and its pending edits. The report
contains summary and per-specification counts, plus per-entity details for
failed checks. A toolbar command can stop its workflow with an error message
that names the missing data, which the viewer displays in a toast. The check
leaves the Data validation panel and saved report history untouched.

#### Shipping a flow graph

```json
{
  "contributes": {
    "flows": [
      {
        "id": "fire-rating-audit",
        "name": "Fire rating audit",
        "description": "Flags walls missing Pset_WallCommon.FireRating.",
        "path": "flows/fire-rating-audit.flow.json"
      }
    ]
  }
}
```

`path` is a bundle-relative path to the `*.flow.json` file, cross-referenced against the bundle's file list the same way `exporters[].handler` is — a missing file fails the bundle build. The graph itself is validated when the extension loads: `parseFlowDocument` (structural) and `validateFlowWiring` (registry-aware, the same check the viewer runs on a graph you draw by hand). A graph that fails either check is skipped — named by extension and graph id in a console diagnostic — without taking down the extension's other contributions.

The graph's own `capabilities` array is bounded by what the user actually granted your extension at install (`grantedCapabilities`), not by what your manifest merely declares — a graph asking for more than your extension was granted is rejected the same way a malformed graph is.

In the Flow panel, a contributed graph appears in its own group, marked with its source extension, and is **read-only**: it can be run, but not edited or deleted, until the user clicks "Duplicate to my graphs", which copies it into their own saved graphs under a fresh id. Contributed graph ids are namespaced `ext:<extensionId>:<graphId>` so they can never collide with, or overwrite, a user's own saved graph; uninstalling or disabling the extension removes its graphs from the panel.

#### Writing an exporter that produces CSV

Build it with `ctx.bim.export.csv(...)` rather than joining strings yourself.
That path escapes leading `=`, `+`, `-`, `@`, tab and carriage return, which
Excel, Sheets and LibreOffice otherwise treat as a live formula (CWE-1236). A
model can carry those characters in any text property, so a hand-built CSV
exports them straight into a spreadsheet as executable content.

A cell that is wholly a number (`-0.35`, `+1`) is deliberately left unescaped,
so exported measures still sum. It cannot carry a formula: the only characters
it may contain are `+ - . e E` and the digits, which spell no function name and
no cell reference. `-0.35=cmd` is not wholly a number and is still escaped.

The host cannot add that guard for you. What an exporter returns is an opaque
blob, and escaping it would mean parsing arbitrary third-party CSV and would
corrupt any exporter producing something other than a table. The escaping has
to happen where the cells are still cells.

Each contribution can carry a `when` clause that gates visibility:

```json
{
  "command": "ext.fire-rating.check",
  "slot": "contextMenu.entity",
  "when": "model.loaded && selection.count > 0"
}
```

The `when` vocabulary is a small allow-list: `model.loaded`, `model.schema`, `model.count`, `selection.count`, `selection.type`, `viewer.open`, `desktop`, `embed`. Unknown keys evaluate to undefined → false.

## Capabilities

Capabilities are the **only** mechanism for an extension to reach beyond its own sandbox. The grammar is:

```
<namespace>.<verb>[:<target>]
```

Examples:

```
model.read
model.mutate:Pset_WallCommon
viewer.colorize
viewer.section
export.create:csv
export.create:*
network.fetch:api.example.com
```

When you declare a capability, the user sees it during install with a plain-English description and a risk badge:

- **Green** - read-only / scoped operations (`model.read`, `viewer.read`, `viewer.colorize`)
- **Yellow** - scoped model mutation, scoped exports, single-host network access (`model.mutate:Pset_WallCommon`, `export.create:csv`, `network.fetch:api.example.com`)
- **Red** - wildcard network egress, entity deletion, wildcard mutation, unknown capabilities (`network.fetch:*`, `model.delete`, `model.mutate:*`)

!!! warning "Be specific"
    Declare the narrowest capability that works. `model.mutate:Pset_WallCommon` is far less alarming than `model.mutate:*` — and the user is much more likely to grant it.

The full catalogue lives in `packages/extensions/src/capability/catalogue.ts`. The CLI prints it:

```bash
npx @ifc-lite/cli ext capabilities
```

## Writing entry code

Entry files are plain JS — no `export`, no `import`, no module shenanigans. The wrapper injects a `ctx` parameter when it calls your function:

```js
// src/commands/check.js
async function run(ctx) {
  const walls = await ctx.bim.query.byType('IfcWall');
  const missing = [];
  for (const wall of walls) {
    const fireRating = await ctx.bim.query.property(wall, 'Pset_WallCommon', 'FireRating');
    if (fireRating == null || String(fireRating).trim() === '') missing.push(wall);
  }
  // Visual feedback via the viewer.colorize capability.
  if (missing.length) {
    await ctx.bim.viewer.colorize(missing, '#ff0000');
  }
  return { missing: missing.length };
}
```

Validate and pack from the parent directory.

```bash
npx @ifc-lite/cli ext validate fire-rating
npx @ifc-lite/cli ext pack fire-rating --out fire-rating.iflx
```

Import the bundle, grant `model.read` and `viewer.colorize`, load an IFC
with walls, and run **Check fire ratings** from the palette. Walls whose
occurrence property is absent or blank turn red. The command leaves other
colors alone. If nothing changes, inspect a wall's `Pset_WallCommon` and
check the grants under **Installed**. This example has no declared
manifest tests because it needs the viewer’s property and coloring methods.

### What's in `ctx`

| Field | Capability gate | Notes |
|-------|----------------|-------|
| `ctx.bim` | All bim namespaces are reachable through `ctx.bim`. | Method calls are checked at runtime against your granted capabilities; denied calls throw `CapabilityDeniedError`. |

Use the sandbox calling convention inside viewer extensions. For example,
`ctx.bim.query.byType('IfcWall')` returns the wall list directly. The
standalone SDK uses a query builder with `bim.query().byType('IfcWall').toArray()`.

Viewer commands can call `await ctx.bim.network.fetch(url, options)` when the
user granted `network.fetch:<host>`. Use an HTTPS URL for a granted host.
The response contains `status`, `headers`, `body`, and `truncated`.
Requests omit browser session credentials, follow the page's CORS rules,
and reject redirects.

### What's NOT available

- `globalThis`, `window`, `document`, `navigator`
- `fetch` (use `ctx.bim.network` with `network.fetch:<host>` capability)
- `eval`, `new Function(...)`, dynamic `import(...)`
- File system APIs
- Web Workers, WASM instantiation

The sandbox runtime blocks these at execution time. The AI authoring pipeline additionally runs a static AST walker (`validate/code.ts`) that flags a subset of them (`globalThis`, `window`, `process`, `document`, `self`, plus `eval` / `new Function` / dynamic `import`) during its repair loop. Note that `ext validate` does not run that walker, so hand-authored code is only caught when it runs in the sandbox.

### Async handlers

The test runner waits for the value returned by an `async function run(ctx)`
before applying the matchers. Return the result you want to test and
`await` operations the result depends on. The Command Palette reports errors
but does not display the returned value.

### Reading element bounds

A viewer command with `model.read` can use `await ctx.bim.model.bounds(entity)`
to read an element's world-space axis-aligned box. Pass a query result or
its `{ modelId, expressId }` reference. The `min` and `max` corners are
`[x, y, z]` tuples in IFC Z-up metres, including workspace placement.
The method returns `null` when the element's bounds are unavailable.

## Widgets

Widgets are JSON descriptions of UI you contribute to a dock panel. The widget DSL has 16 node types — `Stack`, `Group`, `Text`, `Field`, `Button`, `Table`, `Chart`, `Markdown`, `Tabs`, `Separator`, `EmptyState`, `Spinner`, `ErrorBanner`, `EntityList`, `Tree`, `KeyValueGrid`.

```json
{
  "type": "Stack",
  "direction": "vertical",
  "children": [
    { "type": "Text", "content": "Fire rating audit", "variant": "heading" },
    {
      "type": "Button",
      "label": "Run check",
      "command": "ext.fire-rating.check",
      "tone": "primary"
    },
    {
      "type": "Table",
      "binding": "$.results",
      "columns": [
        { "header": "Wall", "binding": "name" },
        { "header": "Storey", "binding": "storey" }
      ]
    }
  ]
}
```

Bindings (`$.results`, `$.foo.bar`) read from the state your entry function returned. Buttons dispatch commands through the host (capability-checked).

Reference the widget from a `dock` contribution:

```json
{
  "contributes": {
    "dock": [
      {
        "id": "fire-rating-panel",
        "slot": "dock.right",
        "title": "Fire Ratings",
        "widget": "widgets/panel.json"
      }
    ]
  }
}
```

The renderer validates the widget JSON against the DSL schema before mounting; malformed widgets fail gracefully with a structured error.

## Tests

The CLI and viewer share the manifest test runner. Each test needs a
command declared in `contributes.commands` and mapped in `entry.commands`.
This is the test in the starter manifest.

```json
{
  "tests": [
    {
      "name": "returns the starter greeting",
      "command": "ext.starter.hello",
      "fixture": "empty-model",
      "expect": { "regex": "^hello$" }
    }
  ]
}
```

Run `ext test` only on code you trust. The CLI uses an in-process JavaScript
runner. The viewer uses a separate QuickJS sandbox.

### Matchers

| Matcher | Purpose |
|---------|---------|
| `mimeType` | Strict equality against `value.mimeType`. |
| `minBytes` / `maxBytes` | Byte-length range on `value.bytes`, `value.text`, or a string return. |
| `regex` | RegExp match against text representation. Capped at 256 chars for safety. |
| `jsonShape` | Recursive shape check. `{type: "string"}` descriptors match by type; nested objects recurse; arrays optionally check the first-element shape. |

Matchers accumulate — every failing matcher is reported in one go so you don't fix-and-rerun.

### Fixtures

The CLI supplies an empty `ctx.bim` to `ext test`. Naming a fixture does
not load a model. If the CLI reports an undefined query, check whether the
handler needs model services. Keep CLI tests focused on handlers that can
run without those services.

The viewer's **Run tests** and **Repair** actions use synthetic fixtures.
Choose `residential-small` (12 walls), `office-medium` (120 walls) or
`empty-model` (no entities). These provide `query.byType` and `query.count`.
To check real property values and colors, run the command itself on an
open model.

```bash
npx @ifc-lite/cli ext test my-tool --bail --json
```

`--bail` stops at the first failure. The CLI exits nonzero if any test
fails or if there are no tests. For a bundle without tests, use
`ext validate` on its directory to check references before packing.

## Forking an existing extension

In the Extensions panel, enable the extension and click **Fork**. This requires AI chat. The host seeds the chat with:

- The full manifest (in an `ifc-extension-manifest` fenced block)
- Up to 6 bundle files, each truncated at 4,000 characters and fenced with `ifc-extension-code` / `ifc-extension-widget`
- A prompt asking what you want to change

The AI then runs the same authoring loop as a fresh bundle, modifying instead of creating. When you re-install, the Capability Review screen surfaces the diff vs your existing install (new / dropped capabilities are highlighted).

## The authoring loop

When the AI authors an extension, the pipeline is:

1. **Plan** — the LLM proposes an `AuthoringPlan` (summary, contributions, capabilities, triggers, tests). The user approves / edits via the Plan Card.
2. **Synthesize** — the LLM produces a fenced bundle (manifest + code + widgets).
3. **Validate** — the host parses each fenced block, runs the manifest validator, the widget validator, the code AST walker, and cross-references commands ↔ entry paths.
4. **Dry-run** — tests execute against the candidate bundle with tightened sandbox budgets (25% memory, 50% CPU of production).
5. **Repair** — if any step fails, structured diagnostics feed back as a user turn. Up to 4 attempts, 90 s per attempt, 6 min total.
6. **Install** — the resulting `.iflx` goes through the standard Capability Review screen before installing.

When the chat detects an authoring intent (you said something like "make a button that ...", "always color walls red"), it shows an **Authoring** chip in the header and attaches the full authoring contract (manifest schema + widget DSL + capability catalogue + style rules) to the system prompt. The contract is cached via Anthropic prompt caching, so subsequent authoring turns in the same session are cheap.

## Environment requirements

The Repair queue needs to know the current SDK version to evaluate
extension `engines.ifcLiteSdk` ranges against it. The viewer reads this
from a Vite-injected `__APP_VERSION__` define:

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
});
```

If you fork the viewer or build it outside this repo's `vite.config.ts`,
add the same define — without it, the Repair tab shows
"SDK version unknown — cannot revalidate" instead of running the
compatibility check (a deliberate no-op rather than a false-positive
flood of "outdated" verdicts).

## Signing bundles (Phase 5 preview)

For shared / hosted distribution, bundles can be Ed25519-signed.

```bash
# Generate a keypair.
npx @ifc-lite/cli ext keygen --out ~/.config/ifclite/key

# Pack + sign in one shot.
npx @ifc-lite/cli ext pack ./my-bundle \
  --out my-bundle.iflx \
  --sign --key ~/.config/ifclite/key.private.iflk

# Or sign an existing bundle / directory after the fact.
npx @ifc-lite/cli ext sign ./my-bundle --key ~/.config/ifclite/key.private.iflk --out my-bundle.iflx

# Verify against a known public key.
npx @ifc-lite/cli ext verify my-bundle.iflx --key ~/.config/ifclite/key.public.iflk
```

The signature commits to a canonical hash of the bundle contents + the `signedAt` timestamp (domain-separated to defeat substitution attacks). Verification recomputes the hash and runs `crypto.subtle.verify`. See the [signing & registry RFC](../architecture/ai-customization/10-registry-and-signing.md) for the full design.

## Troubleshooting

??? question "The authoring loop says 'banned global'"
    Your code references `globalThis`, `window`, `process`, `document`, or `self`. The AST walker (`validate/code.ts`) flags these during the AI authoring / repair loop (`ext validate` does not run it). Remove the reference - the sandbox runtime would block the access anyway, this just surfaces it earlier.

??? question "Manifest fails with `Command "..." is referenced but not declared`"
    The cross-reference validator says a `toolbar` / `contextMenu` / `keybinding` contribution names a command that's not declared in `contributes.commands` or `entry.commands`. These are two different sides: `contributes.commands` declares the command's UI metadata (id, title, icon), while `entry.commands` maps the command id to its handler file. The viewer and test runner require both to run the command. Add whichever side is missing, or remove the reference.

??? question "Pack succeeds but install fails with 'entry script missing'"
    The manifest's `entry.commands["x"]` points at a file that isn't in the bundle. Check the relative path and filename casing on disk. Run `ext validate` on the bundle directory so it can check the file map. Passing only `manifest.json` checks the manifest alone.

??? question "I want to inspect a packed `.iflx` without installing"
    `ext verify <file>.iflx` unpacks the bundle and prints its `id@version` and signature status (fingerprint and `signedAt` when signed; `--json` for machine output) without writing anything to the viewer's storage. It does not list the files or capabilities; run `ext validate` on the unpacked directory for the manifest checks.

## Next steps

- [Extensions](extensions.md) — install and use extensions
- [Flavors](flavors.md) — bundle your extensions into a shareable profile
- [CLI reference](cli.md#ext-extension-toolkit) — every `ext` subcommand with flags

For native integrations, `NetworkDeniedError.dispatched` from
`@ifc-lite/sandbox/network` is `false` for a URL/scheme/host refusal before
network dispatch, `true` for a refused redirect response, and otherwise
unqualified. A refused redirect does not prove that a POST had no effect;
preserve unresolved write intent instead of retrying automatically.

Direct BCF create errors expose safe failure class and valid HTTP status instead of
remote response bodies, detail URLs or causes. Local preflight diagnostics and
publication gateway refusal/recovery text are retained after actual bearer
redaction. An actual non-2xx redirect response remains uncertain even when the
HTTP client reports it as an API error; it never authorizes an automatic retry.

BCF write receipts keep the validated primary `guid` and optional comment
`topic_guid`, `viewpoint_guid` and `reply_to_comment_guid` values and their fixed
protocol keys unchanged, including null optional relationships. If the server
returns an identifier containing the actual bearer, the
write reports an unknown outcome before owned receipt settlement or output;
there is no automatic retry. DTO data and dynamic keys remain redacted. A short
bearer matching part of the fixed protocol field name does not rename that key.
The browser journal validates closed intent/payload schemas and inspects known
credential values and dynamic keys; fixed names such as `topicGuid` are protocol
names. Unknown fields and credential values or syntax remain refused.
