# @ifc-lite/brand

The IFClite visual identity as plain files: design tokens (CSS custom properties and JSON), the two self-hosted type faces, the mark in SVG/PNG/ICO, and framework-free base component CSS. You normally don't install this yourself: this is IFClite's own visual identity for first-party apps (viewer, landing, embed), not a general BIM library. No JavaScript, no build step, no framework.

```sh
npm install @ifc-lite/brand
```

## Usage

Load the stylesheets in this order. `tokens.css` defines every `--ifl-*` property; `base.css` only reads them.

```html
<link rel="stylesheet" href="node_modules/@ifc-lite/brand/fonts.css">
<link rel="stylesheet" href="node_modules/@ifc-lite/brand/tokens.css">
<link rel="stylesheet" href="node_modules/@ifc-lite/brand/base.css">
```

With a bundler:

```js
import '@ifc-lite/brand/fonts.css';
import '@ifc-lite/brand/tokens.css';
import '@ifc-lite/brand/base.css';
```

Use only the tokens if you bring your own components. Where CSS variables are not available (email, native icons, a canvas renderer), read the same values from `tokens.json`:

```json
{ "color": { "light": { "ink": "#111110" }, "dark": { "ink": "#ededea" } } }
```

| Path | Contents |
| --- | --- |
| `tokens.css` | `--ifl-*` custom properties, light and dark |
| `tokens.json` | The same values for non-CSS consumers |
| `fonts.css`, `fonts/` | `@font-face` for Archivo (variable: wght 100–900, wdth 62–125) and Fragment Mono (400, with italic), latin and latin-ext subsets, plus their OFL licences |
| `base.css` | Page, focus ring and reduced motion; imports the three sheets below |
| `controls.css` | Buttons and form fields |
| `data.css` | Status chips, tables, tabs |
| `chrome.css` | Dialog, toast, title block, mark, wordmark |
| `mark/mark.svg` | The mark: `currentColor` panes and a roof path with class `a` |
| `mark/mark-favicon.svg` | Self-coloured favicon on paper, following the system theme |
| `mark/mark-{16,32,48,64,96,180,192,512,1024}.png`, `mark/favicon.ico` | Raster renders of the favicon (180 is the Apple touch icon size) |

## Tokens

All tokens carry the `--ifl-` prefix. Colours change with the theme; everything else is fixed.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--ifl-paper` | `#fcfcfa` | `#0e0e0c` | Page background |
| `--ifl-paper-2` | `#f2f1ec` | `#171714` | Recessed surface |
| `--ifl-card` | `#f8f7f2` | `#141310` | Raised surface: cards, dialogs |
| `--ifl-ink` | `#111110` | `#ededea` | Primary text, solid controls |
| `--ifl-ink-2` | `#45443f` | `#b4b3ab` | Secondary text |
| `--ifl-ink-3` | `#6b6b64` | `#83837a` | Annotations, keys, hints |
| `--ifl-line` | `#dcdbd4` | `#26251f` | Decorative hairline |
| `--ifl-line-strong` | `#86857b` | `#6e6d64` | Strong rule: chip outlines, structural borders |
| `--ifl-control` | `#86857b` | `#6e6d64` | Control borders (inputs, secondary buttons), ≥3:1; same value as `line-strong` |
| `--ifl-red` | `#e30613` | `#ff2d1a` | Signature red, emphasis only |
| `--ifl-red-ink` | `#c00510` | `#ff5240` | Red as text |
| `--ifl-focus` | `#111110` | `#ededea` | Focus ring (equals ink) |
| `--ifl-scrim` | `#11111059` | `#00000099` | Modal backdrop: ink at 35% in light, black at 60% in dark, so it darkens in both |
| `--ifl-focus-width` | `2px` | | Focus ring width |
| `--ifl-sans` | Archivo stack | | Text |
| `--ifl-mono` | Fragment Mono, then `ui-monospace` | | Labels, keys, figures |
| `--ifl-wide` | `"wght" 800, "wdth" 118` | | `font-variation-settings` for headings and the wordmark |
| `--ifl-text-xs` … `--ifl-text-2xl` | 12, 14, 16, 20, 28, 40 px | | Type sizes |
| `--ifl-tracking` | `0.08em` | | Letter spacing for mono caps |
| `--ifl-space-1` … `--ifl-space-8` | 4, 8, 12, 16, 24, 32, 48, 64 px | | Spacing scale |
| `--ifl-radius` | `0` | | Everything is square |

Contrast is tested in both themes on `paper`, `paper-2` and `card`: `ink`, `ink-2`, `ink-3` and `red-ink` reach 4.5:1, as does paper text on `ink` and on `ink-2` (the primary button's hover); `line-strong`, `control`, `focus` and `red` as a graphic reach 3:1. `line` is decorative and must never be the only boundary of a control.

The token names, the surface, ink and red values, `focus` = `ink`, `control` = `line-strong`, `focus-width`, `wide` and `radius` are a frozen contract (`src/contract.test.ts`): changing one is a breaking change and needs that test edited on purpose. `tokens.json` keeps opaque colours under `color` as `#rrggbb` and translucent ones under `overlay` as `#rrggbbaa`.

## Theme

The dark theme follows `prefers-color-scheme` unless the page pins one on the root element:

```html
<html data-theme="light">  <!-- always light -->
<html data-theme="dark">   <!-- always dark -->
<html>                     <!-- follows the system -->
```

A theme switcher persists the choice in `localStorage` under the key `ifclite-theme`, with the values `system`, `light` or `dark`. For `system`, remove the attribute.

## Components

| Class | What |
| --- | --- |
| `ifl-page` | Paper background, ink text, sans body |
| `ifl-btn` + `--primary`, `--secondary`, `--text` | Solid ink with a paper mono caps label; outline in `control`; underlined text |
| `ifl-field`, `ifl-label`, `ifl-hint`, `ifl-error` | Field wrapper, sentence-case label, hint, error message |
| `ifl-input`, `ifl-select`, `ifl-textarea` | Square, 1 px `control` border, 2 px ink on focus; `aria-invalid="true"` thickens the left edge |
| `ifl-chip` + `--fail`, `--pass`, `--progress`, `--warn`, `ifl-chip__count` | Status chips |
| `ifl-table`, `ifl-num` | Mono caps heads, hairline rows, tabular figures |
| `ifl-tabs`, `ifl-tab` | Mono caps; `aria-selected="true"` gets a 2 px ink underline |
| `ifl-dialog` + `__header`, `__body`, `__footer` | For `<dialog>`: square, 1 px ink border, no shadow, `scrim` backdrop when opened with `showModal()` (see below) |
| `ifl-toast` | An ink strip with mono text |
| `ifl-titleblock`, `__cell`, `__key`, `__value` | Plan-sheet title block; the rules belong to the cells, so a short last row stays open |
| `ifl-mark` | Inline mark SVG; the roof (`.a`) is red |
| `ifl-wordmark` | Mark plus name in wide lettering |

Buttons, tabs, chips, fields, the wordmark and the dialog get a 2 px ink `:focus-visible` ring. Each ring selector is a class plus a pseudo-class, so a page reset such as `:focus { outline: none }` cannot remove it. Transitions are switched off under `prefers-reduced-motion: reduce`.

The dialog backdrop reads `--ifl-scrim` because `::backdrop` inherits from its dialog, as current CSS defines it (measured in Chromium: `rgba(17, 17, 16, 0.35)` light, `rgba(0, 0, 0, 0.6)` dark). An engine that predates that inheritance rule shows no scrim; the dialog itself is unaffected.

The mark takes its colours from CSS, so inline the SVG rather than using `<img>`:

```html
<a class="ifl-wordmark" href="/">
  <svg class="ifl-mark" aria-hidden="true" viewBox="0 0 73.99 100"><!-- paths from mark/mark.svg --></svg>
  IFClite
</a>
```

## Rules

**Status is never colour.** Status reads from fill, pattern and the label text, all in ink:

| Status | Chip |
| --- | --- |
| Fail | `ifl-chip--fail`: solid ink, paper text |
| Pass | `ifl-chip--pass`: outline with a drawn tick |
| In progress | `ifl-chip--progress`: hatched |
| Warning | `ifl-chip--warn`: ink outline, optional `ifl-chip__count` |

Always write the status as a word in the chip; never rely on its look alone.

**Red is emphasis only, at most one red element per view.** The roof of the mark counts. Red never marks a status, an error or a destructive action: errors are ink with weight and a rule, and a destructive button is a primary button whose label says what it does. The tests fail if any component sheet uses red in any other rule.

**The name is always "IFClite".** Capital IFC, lowercase lite, one word, never uppercased by CSS. Lowercase `ifc-lite` only in package names and domains.

## Licence

Code and stylesheets: MPL-2.0. The fonts are under the SIL Open Font License 1.1; see `fonts/OFL-Archivo.txt` and `fonts/OFL-FragmentMono.txt`.
