# @ifc-lite/brand

The IFClite visual identity as plain files: design tokens (CSS custom properties and JSON), the two self-hosted type faces, the mark in SVG/PNG/ICO, and framework-free base component CSS. No JavaScript, no build step, no framework.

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
| `fonts.css`, `fonts/` | `@font-face` for Archivo (variable) and Fragment Mono, latin and latin-ext subsets, plus their OFL licences |
| `base.css` | `ifl-*` component classes |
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
| `--ifl-line-strong` | `#86857b` | `#6e6d64` | Control borders |
| `--ifl-red` | `#e30613` | `#ff2d1a` | Signature red, emphasis only |
| `--ifl-red-ink` | `#c00510` | `#ff5240` | Red as text |
| `--ifl-focus` | `#111110` | `#ededea` | Focus ring (equals ink) |
| `--ifl-focus-width` | `2px` | | Focus ring width |
| `--ifl-sans` | Archivo stack | | Text |
| `--ifl-mono` | Fragment Mono, then `ui-monospace` | | Labels, keys, figures |
| `--ifl-wide` | `"wght" 800, "wdth" 118` | | `font-variation-settings` for headings and the wordmark |
| `--ifl-text-xs` … `--ifl-text-2xl` | 12, 14, 16, 20, 28, 40 px | | Type sizes |
| `--ifl-tracking` | `0.08em` | | Letter spacing for mono caps |
| `--ifl-space-1` … `--ifl-space-8` | 4, 8, 12, 16, 24, 32, 48, 64 px | | Spacing scale |
| `--ifl-radius` | `0` | | Everything is square |

Contrast is tested in both themes on `paper`, `paper-2` and `card`: `ink`, `ink-2`, `ink-3` and `red-ink` reach 4.5:1, as does paper text on ink; `line-strong` and `focus` reach 3:1. `line` is decorative and must never be the only boundary of a control.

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
| `ifl-btn` + `--primary`, `--secondary`, `--text` | Solid ink with a paper mono caps label; outline in line-strong; underlined text |
| `ifl-field`, `ifl-label`, `ifl-hint`, `ifl-error` | Field wrapper, sentence-case label, hint, error message |
| `ifl-input`, `ifl-select`, `ifl-textarea` | Square, 1 px line-strong border, 2 px ink on focus; `aria-invalid="true"` thickens the left edge |
| `ifl-chip` + `--fail`, `--pass`, `--progress`, `--warn`, `ifl-chip__count` | Status chips |
| `ifl-table`, `ifl-num` | Mono caps heads, hairline rows, tabular figures |
| `ifl-tabs`, `ifl-tab` | Mono caps; `aria-selected="true"` gets a 2 px ink underline |
| `ifl-dialog` + `__header`, `__body`, `__footer` | For `<dialog>`: square, 1 px ink border, no shadow |
| `ifl-toast` | An ink strip with mono text |
| `ifl-titleblock`, `__cell`, `__key`, `__value` | Plan-sheet title block |
| `ifl-mark` | Inline mark SVG; the roof (`.a`) is red |
| `ifl-wordmark` | Mark plus name in wide lettering |

Every `ifl-` element gets a visible `:focus-visible` ring, and transitions are switched off under `prefers-reduced-motion: reduce`.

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
| Pass | `ifl-chip--pass`: outline |
| In progress | `ifl-chip--progress`: hatched |
| Warning | `ifl-chip--warn`: ink outline, optional `ifl-chip__count` |

Always write the status as a word in the chip; never rely on its look alone.

**Red is emphasis only, at most one red element per view.** The roof of the mark counts. Red never marks a status, an error or a destructive action: errors are ink with weight and a rule, and a destructive button is a primary button whose label says what it does. The tests fail if `base.css` uses red in any other rule.

**The name is always "IFClite".** Capital IFC, lowercase lite, one word, never uppercased by CSS. Lowercase `ifc-lite` only in package names and domains.

## Licence

Code and stylesheets: MPL-2.0. The fonts are under the SIL Open Font License 1.1; see `fonts/OFL-Archivo.txt` and `fonts/OFL-FragmentMono.txt`.
