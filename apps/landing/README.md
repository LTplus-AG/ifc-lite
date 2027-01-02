# IFClite landing page

> **For maintainers.** Private workspace app for the public landing site and docs shell.

[ifclite.dev](https://ifclite.dev): an endless zoom from a landscape down to the bits of an IFC file, and round
again. Vite, TypeScript, three.js. No framework. The deployed site also carries the MkDocs documentation under `/docs/`.

## Where things are

- `index.html`: the shell. Head, title block, ruler. The content is put in when the page is built.
- `src/content/stops/`: the ten sheets, one HTML file each, with `<title>`, `<lead>`, `<what>`, `<how>`, `<proof>`
  and, for buttons that are always in view, `<acts>`.
- `src/content/sheet-index.html`: the index. It is the footer of the plain document and a dialog over the picture.
- `src/content/plugin.ts`: assembles the page. `{{name}}` is a number from `facts.ts`, `<x-code>` is a code sample.
- `src/content/facts.ts`: every number the page states, read from the repository at build time. If a source is
  missing or has changed its format, the build fails.
- `src/content/credits.ts`: the credits on the page, copied from `world/CREDITS.md`, and which stops say "© swisstopo".
- `src/content/whole-files.ts`: stops the build when a file in `public/` is empty or still being written.
- `viewer-ci.json` supplies both the page and performance guide. [Refresh and verify the snapshot](../../tests/benchmark/README.md#viewer-measurements-for-publication) before publishing. The old engine comparison stays offline.
- `src/ui/`: title block, ruler, notes, index, callout, live demo, reload after a release. Tests: `pnpm test`. `src/main.ts` connects them to the world.
- `src/styles/`: `document.css` is the plain page, `block.css` and `world.css` the page over the picture.
  Those two and `touch.css` are for screens only. Paper gets the plain page, and `print.css` what it needs besides.
- `src/world/`: the picture. Its contract with the page is `src/world/api.ts`.
- `public/world/`: models, textures and stills. The build names each folder after its content (`city-1a2b3c4d`), so browsers
  keep the files for good and a release never mixes old and new files of one stop.
- `public/wasm/`: the engine of the live demo, not committed. `scripts/engine.mjs` fetches it from npm: the version of this commit, or the last
  published one if npm does not have it yet. The build log says which.
- `samples/`: files the page and other sites link to. The demo's engine warms up on `hello-wall.ifc`, so keep it.
  `scripts/plan.mjs` redraws `terrace-og2.svg`, `scripts/og.mjs` the preview image `public/og.jpg`.
- `scripts/headline.mjs` measures how well each headline reads on its picture, on six screens. Run it when a rest pose
  or the light of a level changes.

## Rules for the text

- Every number comes from `facts.ts` or has its source in the repository. No invented output.
- At rest the title block shows one sentence, the entity, the scale and the arrows. The three depths open on demand
  and then stay open. Open it is at most 500 px high at 1440 x 900, on a phone two fifths of the
  screen, 61 % of it with a depth open, and the headline then
  stands in the panel. A panel that goes on below its edge fades out there (`data-more`).
- Hover styles stand in `@media (hover: hover) and (pointer: fine)`. A finger gets `:active` and, from `touch.css`,
  44 px to hit.
- Sizes come from `src/world/journey.ts` through `src/ui/margin.ts`. Never type one.
- All three depths of all ten sheets are in the HTML. Without JavaScript or WebGL the page is a normal document.

Every sheet has an address, such as `#storey`, and so has each of its depths, such as `#storey-how`. The address bar
follows what is open: `src/ui/address.ts`. Anchors of the page before this
one still work: `src/ui/places.ts`.

## Work on it

```sh
LANDING_ONLY=1 bash apps/landing/build-docs.sh   # once: fetches the engine, builds dist/
pnpm --filter @ifc-lite/landing dev              # http://localhost:5181
pnpm --filter @ifc-lite/landing typecheck
```

Hot reload is off. Reload the page, and restart Vite after a change to `vite.config.ts` or `src/content/*.ts`.

## Theme

The brand tokens switch on `<html data-theme>`. Without a choice the page follows the system. The button in the
index stores `light` or `dark` under `ifclite-theme` in `localStorage`, the key every IFClite site uses.

## Deploy

A Vercel project with root directory `apps/landing`. `vercel.json` runs `build-docs.sh`: Vite build, engine, brand
icons, samples, then the API reference and the MkDocs site into `dist/docs/`. `LANDING_ONLY=1` stops before the docs.

Fonts, tokens and the mark come from [`packages/brand`](../../packages/brand).
