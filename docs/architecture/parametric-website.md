<!-- This Source Code Form is subject to the terms of the Mozilla Public
     License, v. 2.0. If a copy of the MPL was not distributed with this
     file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

# Parametric Format Website (Proposed)

Plan for a dedicated website about `ifcx-param`, the open draft format for
parametric building products, and IFC-Lite, which evaluates it.

- **Status:** first stage approved on 2026-12-31. The app is being built on a
  branch; nothing is merged or public.
- **Decides:** what the site claims, what it shows, how it is built and in
  which order.
- **Decisions:** [section 12](#12-decisions).

Statements about the build describe the branch as read on 2026-12-31. Sentences
with *must* are requirements, whether or not the branch meets them yet.

## 1. Decision

Build `apps/parametric`, a one-page site in this monorepo: React, IFC-Lite's own
renderer, and the evaluator in web workers. Its argument is one gesture: **change
a number, and the product, its data and its files change with it, in your
browser, with a hash you can check.**

1. **The page is the product.** Every solid is evaluated live from the
   definition the visitor can read, edit and download.
2. **IFC-Lite draws and computes.** `@ifc-lite/renderer` shows what
   `@ifc-lite/wasm` evaluates, so the site also demonstrates the toolkit.
3. **It works without WebGPU.** The renderer needs WebGPU; the evaluator does
   not. Browsers without it get a designed second view, not an error
   ([section 5](#5-without-webgpu)).
4. **Every number has a source.** It is measured on the visitor's device or
   checked by CI. Nothing is typed into the copy.
5. **Limits are content.** What the format cannot do yet is on the page.

## 2. What we may claim

The site's authority depends on not overstating. This table is binding for all
copy, including page titles, share images and package descriptions.

| Subject | Verified state | Write | Do not write |
| --- | --- | --- | --- |
| Standing | Draft, one evaluator, no adopter, no outside review. IFCX is the JSON encoding of IFC5. | "A draft open standard", "a working title, not a buildingSMART name" | "The IFC5 standard", "the open standard for IFC5" without "draft" |
| Speed | Rendering can hold 60 fps. In development, whole-product evaluations took about 4 to 270 ms by product, on a busy machine. | The time measured on this device, on screen | "60 fps CSG", "real-time", or any of these development timings |
| Booleans | Exact arrangement in 64-bit floats, then coordinates snap to 2⁻²⁰ m, about 1 µm. Open results are refused. | "Closed solids, coordinates on a 1 µm grid" | "Exact", without the grid |
| Same bytes | Pinned digests run on x86_64; arm64 and wasm32 follow weekly in `determinism.yml` | "The same digest on x86_64, arm64 and WebAssembly", linked to the pins | "Always identical", or any browser we do not test |
| Openings | Cutting a wall (`interface.voids`) is not supported | "A facade bay as a product" | "Hosted in a wall", "cuts its own opening" |
| IFC4 and IFC4.3 files | Any boolean makes that representation triangles instead of swept solids | "Swept solids where the definition allows, triangles where it cuts" | "Parametric IFC4" |
| Validation | All 16 reference exports passed the buildingSMART Validation Service for syntax, schema and normative rules, with warnings (2026-12-30) | That sentence, with the date and the warnings | "Certified", or validity for the site's own models before they are tested |
| Agents | One evaluation: 3 of 3 products, one attempt each (2026-12-22) | Those numbers, with "one attempt each" | "AI designs your products" |
| Shared rooms | The module has tests but no production caller | Nothing until the viewer ships it | Any present-tense claim |
| Other formats | We lead on open text, diffs and portable evaluation. Revit families, GDL and PythonParts lead on constraints, sweeps, hosting, 2D symbols and maturity. | Both halves | "Black box" for GDL or PythonParts: both are readable code |

Not supported in evaluator 0.6.0, so never shown as working: `datums`,
`context`, `interface.voids`, `sweep`, path inputs, `element`, 2D operations,
fillets.

## 3. Story

One page, read from top to bottom. The product a visitor chooses in the hero
stays the subject of every section below it.

| Section | It says | It shows |
| --- | --- | --- |
| **Hero** | "Change one number. The product follows." | The product on a studio stage, its inputs, guided changes, a product switch |
| **Proof** | "Same numbers, same bytes" | One row per evaluation, one bar per digest byte. Equal results stack into straight lines; a change breaks only the parts it reaches. |
| **Construction** | "Watch it being made" | Every operation in order, cutters as ghosts, then a slider that cuts the product open |
| **Playground** | "The product is a text file. Edit it." | The definition, diagnostics on the exact line, the evaluated product |
| **Data and files** | "The data moves with the geometry" | Classes, properties, quantities, ports, and the IFCX, IFC4.3 or IFC4 file |
| **Compare** | "Next to what you use today" | The table, with the strengths of the established formats |
| **Developers** | "One evaluator, wherever you work" | Browser, command line and agent snippets |
| **Status** | "It is a draft. Take it apart." | What is missing and what comes next |

### The hero, which is stage 1

The hero must work as a finished page of its own, because it is what is judged
first.

- **In five seconds:** a visitor sees one real product, moves one input, and sees
  the solid, its dimension lines and a value change.
- **Guided changes** name the change, not the feeling: *Width 900 → 1600 mm,
  bowls 1 → 2*.
- **Refusals are part of it.** When a check fails, the last valid product stays
  and the definition's own message appears beside the input that caused it.
- **The readout** gives the time of the last evaluation and how many solids it
  covered, measured on the device.
- **Leaving it** is one click: open the file in the IFClite viewer, or save it.

### Two demonstrations worth adding later

- **A readable diff.** On a small washbasin sample, widening the product by
  10 mm changed the content of 4 of 148 IFC4 lines and kept all 39 GlobalIds.
  Line numbers were ignored. It needs stable identifiers
  ([section 6](#6-architecture)) and must be measured again on a gallery model
  before the page quotes a number.
- **An independent check of the digest.** `outputDigest` is the SHA-256 of
  canonical JSON (RFC 8785), so the page can compute it a second time with
  WebCrypto from the saved IFCX file.

### Voice

- Short declarative sentences. A number, or nothing.
- Name the thing: *bolt pitch*, *port*, *cutter*. Not *content*, *asset*,
  *experience*.
- Banned: seamless, revolutionary, next-generation, unlock, empower, powerful,
  effortless, AI-powered, game-changing, cutting-edge.
- No testimonials, partner logos or user counts. There are none to show.

## 4. Visual direction

**A product photograph you can change.** The live product stands in a dark
studio under softboxes. Reading matter, such as data and comparison, is on
paper. Both use the tokens and type of `@ifc-lite/brand`.

| Rule | Detail |
| --- | --- |
| **One object, full scale** | One product per screen, never inside a card. Panels stand beside it, and the camera frames it in the space they leave. |
| **Geometry is never touched** | The language has no fillets, so edges are sharp. Normals split at real edges. Polish comes from light and finish. |
| **No invented in-between shapes** | A guided change steps the *inputs*, and each step is evaluated. Vertices are never interpolated. |
| **Finishes are the site's** | The format carries a material reference and no finish. Finishes come from the gallery file, and the page says so. |
| **Dimensions come from the result** | Lines and numbers follow the evaluated bounds, never the input. |
| **Mono means machine** | Fragment Mono for definitions, digests, files and measurements; Archivo for sentences. Code shows `>=` as typed, without ligatures. |
| **Colour means change** | The accent marks what the last change reached. It is not decoration. |

**Phones.** The product stays in view while its inputs scroll beneath it. A
vertical swipe always scrolls the page.

**Motion.** With reduced motion, guided changes and construction steps switch at
once.

## 5. Without WebGPU

`@ifc-lite/renderer` is WebGPU only, and there is no WebGL path. A visitor
without WebGPU can still change inputs, see values and checks, compute digests
and save files, because evaluation runs in WebAssembly. The page must make that
obvious instead of showing an empty stage with an apology.

### When it applies

| Case | Found by | Response |
| --- | --- | --- |
| No WebGPU | `navigator.gpu` is absent | Fallback from the first paint; the renderer code is not loaded |
| No adapter, or start fails | `requestAdapter` or renderer start fails | Fallback in place, without a reload |
| Device lost | The renderer reports it | One restart, then fallback with the current values |
| No WebAssembly, or the kernel fails to load | Worker start fails | Picture, text and downloads of the default files; inputs disabled |

### What it shows

1. **At once:** a picture of the model at its default values, rendered at build
   time from the gallery definition, in the same frame as the live stage. The
   layout does not move.
2. **As soon as the kernel is ready:** the live product, drawn on the CPU from
   the same evaluated triangles, with the same camera, finishes and dimension
   lines. It is plainer than the studio picture, but it follows every change, and
   it can be turned and cut open. It draws with fewer pixels while it moves and
   sharpens at rest. A small depth-buffered rasteriser does this; no second 3D
   library is needed.
3. **Always:** inputs, checks, digests, files and downloads, unchanged.
4. **One line, once:** "This browser has no WebGPU, so the processor draws the
   product more simply. Everything else runs as usual." A link says which
   browsers have it.

The picture must never contradict the numbers. If the CPU drawing fails too, the
build-time picture stays and is captioned "Default values", and the changed
sizes appear as text.

The construction and playground sections use the same view.

### Accepted when

- With WebGPU switched off, a visitor can change the width, read the new size,
  see the drawing follow, get the same digests, and save a file that is
  byte-identical to the one saved with WebGPU, for the same request.
- Turning the largest gallery model stays usable on the mid-range phone of M0,
  with a frame time under 100 ms.
- The test runs in CI, where WebGPU is usually missing anyway.
- Nothing on the page says "unsupported" before saying what does work.

## 6. Architecture

### Stack

| Part | Choice | Why |
| --- | --- | --- |
| App | `apps/parametric`, Vite, React, one zustand store per product | Shares code and habits with `apps/viewer` |
| Drawing | `@ifc-lite/renderer/core` | Shows our own renderer; image-based light, tone mapping and temporal anti-aliasing are there |
| Values | `ifcx-param` in WebAssembly | The reference evaluator |
| Solids and digests | `@ifc-lite/wasm/ifcx-param` | The kernel that the pins in CI cover |
| Panel and diagnostics | Leaf modules of `apps/viewer/src/lib/param-panel` and `param-definition` | One implementation of units, steps and text positions |
| Editor | CodeMirror | Loaded with the playground |
| Files | `@ifc-lite/ifcx`, `@ifc-lite/create` | Loaded with the first file |
| Opening in the viewer | `@ifc-lite/embed-sdk` | The round trip is a real load of the saved file |

An earlier draft proposed three.js for its WebGL fallback and a site without a
framework. Using our own renderer and the viewer's panel code outweighs that;
section 5 covers the fallback.

### Component hierarchy

```text
apps/parametric/src
├─ app.tsx                       order of the sections
├─ sections/
│  ├─ hero.tsx                   stage, inputs, guided changes, product switch
│  ├─ proof.tsx                  repeated evaluations and digests
│  ├─ construction.tsx           steps, cutters, cut open
│  ├─ playground.tsx             editor, diagnostics, second product store
│  ├─ data.tsx                   classes, properties, ports, files
│  ├─ compare.tsx  developers.tsx  status.tsx
│  └─ handoff.tsx                dialog with the embedded viewer
├─ ui/                           parameter panel, controls, editor, fingerprint, save-as
├─ stage/
│  ├─ stage-view.tsx             canvas, dimension lines, input handling
│  ├─ viewport.ts                camera, framing, drawing only after a change
│  ├─ stage.ts                   viewport on @ifc-lite/renderer
│  ├─ drawing.ts  raster.ts      viewport on the CPU, section 5
│  ├─ scene.ts  orbit.ts  dimensions.ts
│  ├─ light.ts  studio.ts        computed studio light
│  └─ finishes.ts
├─ engine/
│  ├─ engine.worker.ts           runs the engine; starts helpers for booleans
│  ├─ core.ts                    open, flex, seal
│  ├─ shapes.ts  assemble.ts     reuse of shapes that did not change
│  ├─ steps.ts                   construction steps
│  ├─ file.ts                    IFCX, IFC4.3 and IFC4
│  └─ client.ts  protocol.ts     typed calls; the newest request wins
└─ state/                        product, gallery, files, guided changes
```

`stage-view.tsx` is the only place that chooses between the renderer and the CPU
drawing, so sections do not know which one they got.

### Evaluation

```text
input ─► live worker ─► values, checks ─► new shapes only ─► solids on the stage
              └─ booleans run in up to three helper workers
at rest, 160 ms ─► seal worker ─► whole product from nothing ─► digests, files
```

- **The newest request wins.** One evaluation runs, one waits, and a later change
  replaces the one that waits.
- **Unchanged shapes are reused.** A drag evaluates only the solids whose
  definition changed. Moving a part costs no boolean.
- **Digests come from a full evaluation**, never from reused shapes. The stage
  therefore shows assembled shapes, and the digest describes the sealed product.
  The proof section must say "evaluated from nothing", and a test must compare
  the two for every guided change.

### Files keep their identity

Each saved file must describe the same occurrence with new values, not a new
occurrence:

1. Place the product once per session and keep that base file.
2. For every change, apply `set_inputs` to the same path.
3. Stack the base first and the edit second. In the other order the product was
   missing from the exported file.

A second placement gives new GlobalIds, even at the same path. Without this
rule every download looks like a different product to the receiving software.

## 7. Gallery

The gallery is baked by the native build of the same kernel, from definitions
in the repository.

| Model | Domain | IFC class | Why it is there |
| --- | --- | --- | --- |
| Washbasin station | Architecture | `IfcSanitaryTerminal` | Cut bowls, several materials, water ports |
| Facade bay | Architecture | `IfcCurtainWall` | Repeated parts, moving louvres and sash |
| Expansion vessel | MEP | `IfcTank` | Revolved shell, drilled flange, cut open |
| Steel connection | Structure | `IfcElementAssembly` | Bolt pattern with checks that refuse |

The products are invented, and the page says so beside each one. Checks on the
steel connection illustrate rules; they are not a design check.

### Contract: `public/gallery/gallery.json`

```ts
export interface Gallery {
  schema: 'ifcx-param-gallery/1';
  /** `ifcx-param@0.6.0`; the build compares it with the bundled evaluator. */
  evaluator: string;
  models: readonly GalleryModel[];
}

export interface GalleryModel {
  slug: string;
  title: string;
  tagline: string;
  description: string;
  category: string;
  /** The definition, beside this file. */
  source: string;
  materials: readonly {
    input: string;               // material input of the definition
    child: string;               // baked part: 'Body.ceramic'
    name: string;                // 'Basin'
    finish: string;              // a finish of the site
  }[];
  /** From the product to the camera, Z up. */
  camera?: { direction: readonly [number, number, number] };
  presets: readonly GalleryPreset[];
  /** Digests of the default values, from the native build. */
  stats?: { outputDigests?: Readonly<Record<string, string>> };
}

export interface GalleryPreset {
  id: string;
  label: string;                 // 'Two bowls'
  try: string;                   // 'Width 900 → 1600 mm, bowls 1 → 2'
  values: Readonly<Record<string, StoredValue>>;
  stats?: { outputDigests?: Readonly<Record<string, string>> };
}

/** A number in SI units, or what the definition's input type stores. */
export type StoredValue = number | string | boolean | object;
```

Three additions are needed:

```ts
export interface GalleryModelAdditions {
  /** Build-time picture for section 5, the first paint and share images. */
  poster: { src: string; width: number; height: number; alt: string };
  /** Shown beside the title. */
  notices: readonly ('invented-product' | 'not-a-design-check' | 'etim')[];
  licence: string;               // SPDX identifier of the definition
}
```

### Build checks

The build must fail when:

1. a definition does not load, or lacks the `manufacturer` or `uri` that a file
   needs;
2. a material, part, finish or preset input does not exist;
3. a preset does not evaluate, or a mesh has an open edge;
4. a digest is missing, or the WebAssembly kernel does not reproduce it;
5. the evaluator version differs from the bundled one;
6. a model with ETIM codes lacks the `etim` notice, or text of the ETIM
   dictionary appears. Codes and links are fine, names and descriptions are not.

The gallery definitions also become digest pins beside those in
`rust/ifcx-kernel/tests`, so the weekly arm64 and wasm32 runs cover what the page
shows.

## 8. Budgets

Compressed with Brotli, from the published packages.

| Loads | When | Size |
| --- | --- | --- |
| Kernel | Hero comes into view | 957 kB |
| Evaluator | Hero comes into view | 817 kB |
| Renderer core | Only with WebGPU | 379 kB |
| Editor | Playground comes near | 117 kB |
| File writers | First file | 160 kB |

| Measure | Budget |
| --- | --- |
| Largest contentful paint, mid-range phone on fast 4G | ≤ 1.8 s; it is the poster, not the canvas |
| Poster to live product, laptop at 50 Mbit/s | ≤ 3 s |
| Interaction to next paint while dragging | ≤ 100 ms |
| Layout shift | 0 |
| Frame time while turning the product, reference laptop | ≤ 16.7 ms at p95 |

- Two modules contain an evaluator. If the kernel build can export `flex`, the
  separate evaluator is no longer needed. That is the largest saving available,
  and M0 answers it.
- A stage starts when it comes near, draws only after a change, and rests when it
  leaves the screen.
- With `Save-Data`, the kernel waits for the first touch of an input.

## 9. Delivery

| Change | Where |
| --- | --- |
| App | `apps/parametric` |
| Check, test and build job with a path filter | `.github/workflows/test.yml` |
| Deployment verified after each nightly advance | `pending` in `.github/workflows/deploy-nightly.yml` |
| Lint and unused-code entries | `.oxlintrc.json`, `knip.json` |

**Hosting.** A separate Vercel project for `param.ifclite.dev`, built only from
`production`, like the landing page. It uses the prebuilt WebAssembly
(`pnpm build:wasm:fetch`), so the build needs no Rust. The kernel is
single-threaded and needs no cross-origin isolation.

**Security.** `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`,
`frame-src` for the embedded viewer only. A definition is data: its text is
never inserted as HTML, and no link inside it is followed without a click. The
playground limits size and time, and replaces a worker that does not answer.

**Search and sharing.** The page is rendered by JavaScript today, and without it
shows one sentence. Before the public launch, the build must write the real copy,
the comparison table and the posters into the HTML. Each model gets a share
image of 1200 × 630 from its poster. Structured data describes the software and
the text; the products are invented, so there is no `Product` markup.

**Accessibility.** WCAG 2.2 AA. Native inputs do everything a drag does. The
stage turns with the arrow keys. A polite live region reports settled results
and refusals, not every step.

**Privacy.** No cookies and no page statistics. The embedded viewer loads only
when the visitor asks for it. Nothing typed into the page leaves the device.

## 10. Tests

| Level | Covers |
| --- | --- |
| Unit | Newest request wins; assembled shapes equal the full evaluation; identity of saved files; steps of guided changes |
| Gallery | The build checks of section 7, on every model and preset |
| Browser | Chromium, Firefox and WebKit: load, change, refuse, save, read the file back, compare digests |
| No WebGPU | The acceptance list of section 5 |
| Accessibility | Automated checks, and the hero by keyboard alone |
| Copy | Banned words, and the forbidden wording of section 2 |
| Size | Fails when a chunk grows by more than 5% |

A feasibility page already ran the published 0.5.0 kernel in Chromium, Firefox
and WebKit on one arm64 Mac. A sample washbasin gave the same three digests in
all of them. That supports the approach; it does not replace the browser tests.

## 11. Milestones

Each milestone ends with an exit check that can fail. There are no dates,
because sequence matters more here.

### M0. Groundwork (approved)

- Evaluator 0.6.0 in the released packages, or workspace builds until then.
- App skeleton, engine, gallery file with native digests.
- Times measured on idle devices: a current laptop, a five-year-old laptop, a
  mid-range phone.
- An answer to the two-evaluators question of section 8.

**Exit:** every model and preset passes the build checks; there are timings that
may be published.

### M1. The hero (approved)

- Stage, light, finishes, inputs, guided changes, refusals, readout, saving.
- The view without WebGPU.
- Desktop and phone.

**Exit:** the maintainer has seen the hero, live or in screenshots, with and
without WebGPU, and decides on the rest. Until then the other sections stay on
the branch. Nothing is merged or deployed.

### M2. The page

- Proof, construction, playground, data and files, compare, developers, status.
- Stable identity in saved files, and gallery pins in Rust.

**Exit:** someone who did not write the copy has checked every sentence against
section 2; exports of all four models pass the buildingSMART Validation Service
for syntax, schema and normative rules; an endless evaluation is stopped and the
page recovers.

### M3. Preview

- `param.ifclite.dev`, marked as a preview and kept out of search indexes.
- Copy in the HTML, share images, accessibility audit.

**Exit:** the budgets of section 8 hold on the preview address.

### M4. Public launch

**Exit:** v1.0 of the format is released, the legal review of the output grant
is done, and the maintainer says go.

### Later

- The readable diff and the independent digest check of section 3.
- Two browsers that exchange inputs only and arrive at equal digests, once the
  viewer ships shared parametric editing.

## 12. Decisions

Approved by the maintainer on 2026-12-31:

| Question | Decision |
| --- | --- |
| Scope | M0 and M1. The rest is decided after the maintainer has seen the hero. |
| Address | `param.ifclite.dev`. It says who makes it. A neutral-looking domain would suggest a standards body that does not exist. |
| Launch | A preview first. The public launch comes with v1.0, after the legal review of the output grant. |
| Name | `ifcx-param`, in lower case, in the header, the page title and the share images; "working title" in the footer. The package and the specification keep their names. |

None of this approves a merge, a deployment or a publication. Open: everything
after M1, which the maintainer decides after seeing the hero.

## 13. Risks

| Risk | Sign | Response |
| --- | --- | --- |
| Many visitors have no WebGPU | They see the CPU drawing | Section 5 is part of M1, not a later addition |
| Booleans too slow on phones | Over 100 ms per change in M0 | Evaluate at rest instead of during the drag |
| Reused shapes differ from the full evaluation | The unit test fails | Show the full evaluation at rest, and fix the reuse |
| A kernel change moves digests | Gallery check fails | Bake again in the same pull request, with the reason |
| The draft language changes | A definition stops loading | Definitions move with the evaluator in one pull request |
| Readers take the products for real ones | Questions about buying them | The notice stands beside each title |
