# IFClite landing page

Static landing page for IFClite. Plain HTML/CSS/JS: the page itself needs no
build step. The deployed site also carries the MkDocs documentation under
`/docs/` (see Deploy).

## Files

- `index.html` — page markup, theme-init + theme-toggle scripts, the sheet-number
  scroll spy and the hero dimension-line replay
- `styles.css` — design system + all section styles (light and dark themes), on
  the `@ifc-lite/brand` tokens
- `app.jsx` — React widgets (pipeline, code tabs, package picker, bench explorer,
  stack builder, browser test), compiled in the browser by Babel standalone
- No fonts, tokens or icons of its own: `build-docs.sh` copies them from
  [`packages/brand`](../../packages/brand) (`@ifc-lite/brand`) into the deployed site. `tokens.css`,
  `fonts.css` and the woff2 faces (Archivo and Fragment Mono, SIL OFL 1.1) land in `brand/`; the
  mark's favicon, touch icon and PNG renders at the site-root icon paths, and its 1024 px render at
  `assets/logo.png` (the social preview). The mark itself is inlined in the nav and footer
  (`currentColor` panes plus the tower roof, `.a`, red via CSS)
- `bench-data.json` — source of truth for the benchmark rows. `pnpm docs:generate`
  rewrites only the `landing-bench` region in `app.jsx`; the Holter figures in
  `index.html` are kept in sync by hand (see the `keep in sync` comments there)
- `samples/` — the hello-wall sample files the `app.jsx` widgets load and link
- `build-docs.sh` — the Vercel build (see Deploy)
- `vercel.json` — Vercel project settings and response headers
- `manifest.json`, `robots.txt`, `sitemap.xml` — app manifest and crawler metadata

## Theme

Light and dark themes are driven by `<html data-theme>`, which the brand tokens
switch on. The toggle in the nav persists the choice to `localStorage`
(`ifclite-theme`, the key every IFClite site uses, kept per origin; the page's old `paper` / `dusk`
values are read as `light` / `dark`); first visit follows the OS
`prefers-color-scheme`. Type is Archivo with Fragment Mono for code, self-hosted
from `brand/fonts/`.

## Local preview

Stage the page with the brand files, then serve it over HTTP (the React/Babel
CDN scripts need a real origin):

```sh
LANDING_ONLY=1 bash apps/landing/build-docs.sh
npx serve apps/landing/dist
```

## Deploy

Ships as a separate Vercel project with root directory `apps/landing`.
`vercel.json` sets the build command `bash build-docs.sh` and the output
directory `dist`. The script copies this folder into `dist/`, builds the API
reference (`docs:api`) from the locked workspace, and builds the MkDocs site
from the repository's `mkdocs.yml` into `dist/docs/`. Run it locally with
`bash apps/landing/build-docs.sh`, then serve `apps/landing/dist`. The folder is
not a pnpm/turbo workspace package — it has no `package.json` on purpose.

## Origin

Recreated from a Claude Design handoff bundle. Benchmark numbers come from
`bench-data.json`, whose methodology and raw runs are in
[louistrue/profiling@apples-to-apples-with-native](https://github.com/louistrue/profiling/tree/apples-to-apples-with-native).
