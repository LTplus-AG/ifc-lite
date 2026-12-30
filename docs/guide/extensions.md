# Extensions

IFClite extensions are **small, sandboxed bundles** that add commands, panels, lenses, exporters, or context-menu items to the viewer. They run inside a QuickJS-WASM sandbox with explicit capability grants — they cannot read your file system, hit the network, or mutate your model unless you've granted them permission.

This guide covers the user-facing side: installing an extension someone shared with you, running it, managing it, and the Ideas panel that suggests new ones based on what you do most. For authoring your own, see [Authoring Extensions](extension-authoring.md).

## What is an extension?

A `.iflx` file is a gzipped JSON bundle containing:

- a **manifest** declaring what the extension contributes (commands, panels, etc.) and which capabilities it needs
- one or more **JavaScript modules** that run in the sandbox when triggered
- optional **widget JSON** describing UI to render inside a panel
- optional **declared tests** the runner can execute against the extension

The viewer enforces three things for every extension:

1. **Capability gating.** Each extension declares a list like `model.read`, `viewer.colorize`, `export.create:csv`. You see and approve each one before install.
2. **Sandbox isolation.** Extension code never touches the page's `globalThis`, `window`, `document`, or `fetch`. Everything goes through the `ctx.bim` API.
3. **Audit logging.** Every install, enable, disable, capability grant, and unexpected runtime error is recorded in the local audit log.

## Quick start

### Install a `.iflx` file

1. Open the viewer.
2. Open the **Command Palette** (`Ctrl+K` / `Cmd+K`) and run **"Extensions"** — the Extensions panel docks on the right.
3. Click **Import** and choose the `.iflx` file, or drag it onto the **Installed** tab’s list area.
4. The **Capability Review** dialog opens:

    - The header shows the overall risk tier (green / yellow / red).
    - Each requested capability has a per-row description and risk badge.
    - Uncheck any capability you don't want to grant — the extension still installs, but methods that need the denied capability will fail loudly at runtime.
    - Click **Source** to read the bundle's code before approving.
    - If you keep a red-tier capability checked, type `approve` to confirm.

5. Click **Install**. Under **Installed**, check the extension ID, version
   and enabled switch. To try the [starter bundle](extension-authoring.md#quick-start),
   find `com.example.my-tool` and choose **Run tests**. The starter checks
   that the command returns `hello` without changing the model.

!!! tip "Review grants again when updating"
    When the bundle ID matches an installed extension, the review compares
    the new requests with your previous **grants**. A capability you declined
    before can appear as new. The checkboxes start selected, so uncheck any
    permissions you still want to withhold. Confirmation depends on which
    red-tier permissions remain selected, including ones you granted before.

### Run an extension command

Any way you'd run a built-in command works for extensions:

- **Command Palette** (`Ctrl+K` / `Cmd+K`) → search by command title, command ID or extension ID. Check the extension ID in the result before running it.
- **Toolbar** — if the extension contributes a `toolbar.right` button it sits next to the built-in tools
- **Keybinding** — if the extension declares one
- **Context menu** — right-click on an entity / canvas surfaces contributed items the extension declared with a matching `when` clause

### Run an extension exporter

Installed exporters appear alongside the built-in formats in Export controls and the Command Palette. Activity names the exporter and its owning extension, and stays running until its output is published for download. Closing the surface keeps the job visible. A handler or download failure marks that job Failed and retains the native error notification. These exports currently cannot be cancelled.

### Enable, disable, uninstall

In the Extensions panel each row has:

| Control | What it does |
|---------|-------------|
| ![fork] Fork | Open the bundle in chat for [editing](extension-authoring.md#forking-an-existing-extension). Requires AI chat and an enabled extension. |
| ![tests] Run tests | Run the enabled extension’s declared tests. The button is disabled while tests run. |
| Switch | Enable / disable without uninstalling — the bundle stays on disk, contributions register on enable |
| ![trash] Trash | Uninstall — removes the bundle bytes, the install record, and revokes all grants |

[fork]: data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNCIgaGVpZ2h0PSIxNCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9ImN1cnJlbnRDb2xvciIgc3Ryb2tlLXdpZHRoPSIyIj48Y2lyY2xlIGN4PSIxOCIgY3k9IjYiIHI9IjMiLz48Y2lyY2xlIGN4PSI2IiBjeT0iNiIgcj0iMyIvPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTgiIHI9IjMiLz48cGF0aCBkPSJNNiA5djJjMCAuNTUyLjQ0OCAxIDEgMWg2Ii8+PHBhdGggZD0iTTEyIDEydjMiLz48L3N2Zz4=
[tests]: data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNCIgaGVpZ2h0PSIxNCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9ImN1cnJlbnRDb2xvciIgc3Ryb2tlLXdpZHRoPSIyIj48cGF0aCBkPSJNNCAyMmgxNiIvPjxwYXRoIGQ9Ik0xMCAxNHY0YTIgMiAwIDAgMCAyIDIiLz48cGF0aCBkPSJNMTQgMnY2bC0zIDR6Ii8+PC9zdmc+
[trash]: data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNCIgaGVpZ2h0PSIxNCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9ImN1cnJlbnRDb2xvciIgc3Ryb2tlLXdpZHRoPSIyIj48cGF0aCBkPSJNMyA2aDE4Ii8+PHBhdGggZD0iTTE5IDZ2MTRhMiAyIDAgMCAxLTIgMkg3YTIgMiAwIDAgMS0yLTJWNiIvPjxwYXRoIGQ9Ik04IDZWNGEyIDIgMCAwIDEgMi0yaDRhMiAyIDAgMCAxIDIgMnYyIi8+PC9zdmc+

## The Extensions panel

Four tabs across the header. **Ideas** appears only when the viewer's AI chat is available.

=== "Installed"

    Check **Unavailable extension placements** above the list for any controls the viewer cannot display. Each installed row shows the ID, version, installation date, grant count and up to four granted capabilities.

=== "Ideas"

    Suggestions from the local pattern miner. The miner watches recurring sequences in your action log ("you loaded a model, applied a lens, exported CSV — 5 times in 3 sessions") and proposes one-click tools. Each card has an **Author it** button that opens the [Plan Card](#plan-card) so you can edit the proposal before the AI authors the bundle. See [Self-improvement loops](#self-improvement-loops).

=== "Repair"

    Surfaces SDK-update compatibility. When the viewer version moves, extensions whose declared `engines.ifcLiteSdk` range no longer matches are flagged here with their failing test detail. Click **Repair** to seed the chat with a fix prompt. This tab does **not** run on mount — click **Run check** to spin up the sandboxes.

=== "Audit"

    Append-only ledger of lifecycle events: `install`, `uninstall`, `update`, `enable`, `disable`, `activate`, `deactivate`, `capability_grant`, `capability_revoke`, `mutation_summary`, `network_fetch`, `unhealthy`, `killed`. Filter by event kind, export the log as JSON, or clear it.

The local action log and prompt overlay controls are under **Settings → Privacy**, not in this panel. See [Privacy](privacy.md).

## Capability Review screen

The Capability Review modal is the consent boundary for everything an extension can touch. Three things make it stricter than a typical "Accept" button:

1. **Per-row checkboxes.** You can grant `model.read` while denying `network.fetch:*`; the extension installs, calls that need the denied capability throw a structured `CapabilityDeniedError`.
2. **Risk tiers.** Green is read-only / scoped. Yellow needs a second look (scoped mutation, scoped export, single-host network access). Red is wildcard network egress, entity deletion, wildcard model mutation, or an unknown capability — those force you to type `approve` before the Install button enables.
3. **Source preview tab.** Click **Source** to browse the manifest plus every JS/widget file in the bundle. Comes from the bundle's `files` map, not an external link; you read the actual installed code.

!!! warning "Unknown capabilities are red"
    A capability the host doesn't recognise is treated as high-risk by default — we'd rather over-warn than under-warn. If a bundle requests something like `experimental.foo:bar` the row shows red until that capability lands in the catalogue.

## Self-improvement loops

The Ideas panel is one of three loops the viewer runs locally. The miner watches your action log; the memory extractor watches your chat transcript; the repair queue watches SDK bumps.

### Pattern miner → Ideas

The miner runs on idle (default: after 60 s of inactivity, no more than once per 5 min). It scans the local action log for **frequent intent sequences** — e.g. `model.load → lens.apply → export.run` — and emits the top-scoring ones, filtered against extensions you already have.

Click **Re-mine** in the Ideas panel to force a run without waiting for idle.

### Plan card

Clicking **Author it** on an Ideas card opens the **Plan Card**: a structured proposal showing summary, rationale, planned contributions, requested capabilities (each with a risk badge), triggers, and tests. You can:

- Edit the summary inline
- Remove contributions you don't want
- Untick capabilities the plan over-requests
- Hit **Author it** to seed the chat with the plan as a starting prompt

The chat panel then drives the regular [authoring pipeline](extension-authoring.md#the-authoring-loop).

## Sandbox limits

Every extension runs with explicit resource caps:

| Limit | Default | Purpose |
|-------|---------|---------|
| Memory | 64 MiB | Heap cap, enforced by QuickJS `setMemoryLimit` |
| CPU | 5 s sync | Interrupt handler kills runaway loops |
| Stack | 1 MiB | `setMaxStackSize` |
| Globals | none | No `globalThis`, `window`, `document`, `fetch` access — only `ctx.bim` + injected globals |

When the authoring loop runs an extension's tests against a candidate bundle, those defaults tighten further (25% memory, 50% CPU) so a broken extension fails fast instead of burning your budget.

## Safe mode

If an extension is misbehaving and you can't reach the Extensions panel, append `?safe=1` to the viewer URL. Safe mode:

- Skips automatic flavor activation
- Doesn't load any installed extension code
- Surfaces a banner so you know the UI is intentionally minimal
- Leaves the storage / install records intact — you can still uninstall from the panel once you've reached it

```
https://your-viewer.example.com/?safe=1
```

## Troubleshooting

??? question "An extension doesn't appear after install"
    Open **Extensions → Installed** and check the ID and enabled switch.
    If a button is missing, look under **Unavailable extension placements**
    for its slot and reason. For example, the viewer renders `toolbar.right`
    but leaves `toolbar.left` and `toolbar.center` unavailable. Search for
    the command in the palette by extension ID. If you own the bundle,
    [choose a supported placement](extension-authoring.md#contribution-slots)
    and repack it.

??? question "A command throws `CapabilityDeniedError`"
    Review the extension's grants under **Installed**. Use **Import** with
    the same bundle to inspect **Source** and the requested permissions.
    If you trust the operation, select the required permission and install
    again. If the bundle never requested that permission, ask the author
    for an updated bundle. You can disable the extension in the meantime.

??? question "Tests fail with `Referenced file "src/foo.js" not found in bundle.`"
    The manifest declares an entry that isn't packed into the `.iflx`. If you authored the bundle, run `ifc-lite ext validate <bundle-dir>` to catch this before packing.

??? question "I want to inspect what an extension is doing"
    The **Audit** tab logs every lifecycle event and unhealthy runtime error. Capability denials are also warned to the browser DevTools console with an `[ext:<id>]` prefix. `console.log` / `warn` / `error` calls from sandbox code are captured into the run result (they show up in test runs via `ext test` and in the authoring loop's diagnostics).

## Next steps

- [Authoring extensions](extension-authoring.md) — build your own with the CLI
- [Flavors](flavors.md) — bundle your extensions + lenses + settings into a shareable profile
- [Privacy](privacy.md) — what gets stored locally and how to clear it
