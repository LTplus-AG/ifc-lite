# 07: Content ecosystems, distribution, and evaluation runtimes

Key names and rules proposed in this report are superseded by the [spec sketch](../spec-sketch.md).

Scope: (A) how parametric product content is made, distributed, licensed and versioned today, and which registry models are worth copying; (B) which evaluation runtime a portable, safe, deterministic parametric-object standard on IFCX should use. Research date 2026-12-03. Claims without a source are marked **(unverified)**. Vendor marketing is flagged where it is the only source.

---

## Part A: Content ecosystems and distribution

### A1. What the market looks like

**Revit dominates downloads, so manufacturers build Revit first.** BIMobject's own figures for Jan-Nov 2021: Revit 77.4% of downloads, Archicad 9.3%, SketchUp 3%, other 10.3%. Archicad reaches 20.8% in Europe, and SketchUp beats Archicad in Asia (4.6% vs 3.4%) ([BIMobject, 100 million downloads](https://business.bimobject.com/blog/what-100-million-downloaded-files-mean-for-manufacturers/)). Self-reported and dated, but it matches the BIM4M2 survey of about 200 manufacturers: 74% used Revit, and only a quarter planned to add other formats ([PBC Today](https://www.pbctoday.co.uk/news/uncategorized/adoption-bim-product-manufacturers-4/18436/)). For a new standard, regional demand (Archicad in Europe) is what justifies multi-format output, and manufacturers already find that expensive.

**Platforms.**
- *BIMobject*: the largest commercial portal. It sells development and a yearly "Content Maintenance as a Service". Its pitch is that objects must "open and function correctly in the version of Revit or Archicad the architect is using today", and that it updates RVT, RFA, GDL, SKP and IFC so "your entire library stays aligned" ([BIMobject CMaaS](https://business.bimobject.com/solutions/bim-object-development/cmaas/)). A paid service whose main job is version and format churn shows where manufacturer cost goes. BIMobject also reports that 83% of users "intend to specify" when downloading ([2022 in numbers](https://business.bimobject.com/campaign/bimobject-2022-reviewed-in-numbers)). Downloads are a sales lead, so telemetry and attribution matter to manufacturers.
- *NBS National BIM Library / NBS Source* (UK, now Hubexo): free to use, "platform-neutral" ([NBS](https://www.thenbs.com/services/our-tools/nbs-national-bim-library)). Objects fall under a general licence that is "non-exclusive, non-transferable", for "the purposes for which the Products and/or Services have been provided" ([NBS ID Licence](https://www.thenbs.com/legal/nbs-id-licence-agreement)). I could not find a specific clause on redistributing objects inside project deliverables **(unverified gap)**.
- *Autodesk Content Catalog*: Autodesk bought UNIFI in 2023 ([AEC Magazine](https://aecmag.com/bim/autodesk-content-catalog/)) and launched Content Catalog in August 2024 as a "single source of truth for storing, versioning, and accessing BIM content" for Revit 2021-2025 ([Autodesk blog](https://www.autodesk.com/blogs/aec/2024/08/15/introducing-content-catalog-the-new-bim-management-tool-for-aeco/)). It added Content Request and materials in Nov 2025 ([Autodesk blog](https://www.autodesk.com/blogs/aec/2025/11/20/content-catalog-introduces-content-request-and-revit-materials-support/)). It is a firm-internal library tied to one vendor, not an open distribution format.
- *CADENAS PARTsolutions*: generates many native formats from one parametric master ([CADENAS](https://partsolutions.com/?p=26964), vendor). It is the closest existing commercial version of "author once, emit many". It is proprietary, but it shows manufacturers will pay for single-source authoring.

### A2. Manufacturer pain points

1. **Yearly host-version churn.** Revit files only upgrade forward. Autodesk advises stepping through releases when a direct upgrade fails ([Autodesk support](https://autodesk.com/jp/support/technical/article/Revit-Upgrading-a-project-to-a-newer-release)). Batch-upgrade tools exist on the Autodesk Marketplace because doing it by hand is slow ([Marketplace listing](https://marketplace.autodesk.com/apps/26f0ba67-7e3d-41f8-94c6-42a7e2c0da30)). Converters such as SketchUp's Revit importer lag behind new Revit releases ([SketchUp help](https://help.sketchup.com/it/revit-version-compatibility)).
2. **N formats per product.** RFA, GSM (GDL), SKP, DWG and IFC each need their own authoring skills and their own QA. Parametric behaviour is the part that does not convert: GDL is imperative script and Revit families are constraint-plus-formula. IFC carries mostly baked geometry, so it goes through but the parametrics are lost. **(Unverified: no cost survey found.)** I found no published per-format cost benchmarks. BIMobject quotes per project ([FAQ](https://business.bimobject.com/faq/bim-content-development-maintenance-faq/)).
3. **Data versus geometry.** NBS *What Specifiers Want 2023*: 69% of about 600 respondents need BIM objects. They want them "data-rich without unnecessary, complex geometric information that creates unnecessarily large data files" ([Construction Management](https://constructionmanagement.co.uk/what-do-we-want-bim-objects/); [NBS report](https://reports.thenbs.com/what-specifiers-want-2023/)). Earlier NBS/CPA work: 71% of manufacturers wanted to provide more objects ([NBS 2017](https://www.thenbs.com/knowledge/top-takeaways-from-the-nbs-manufacturers-bim-report-2017)), and 77% of specifiers said manufacturers should provide more ([Specification Online 2016](https://specificationonline.co.uk/articles/2016-03-22/specifiers-call-for-manufacturers-to-supply-more-bim-objects)).
4. **Quality and property schemas.** The NBS BIM Object Standard has five requirement groups: general, information, geometry, functional and metadata. It fixes a property precedence order (IFC, COBie, NBS_General, NBS_Data, user-defined) so that each property occurs once ([NBS BOS](https://www.thenbs.com/our-tools/nbs-bim-object-standard); [information requirements](https://www.thenbs.com/knowledge/exploring-the-nbs-bim-object-standard-information-requirements)). It ships Revit templates with shared parameters. NBS pages say it is maintained, but one catalogue lists a 2019 edition as withdrawn ([IHS](https://cis.ihs.com/CIS/document/325780)), so the current edition is unclear **(unverified)**. Lesson: the market accepts conformance marks such as the green BOS stamp. A machine-checkable conformance profile is worth more than a prose one.

**What manufacturers said they want** (synthesis of the sources above; there is no single survey that asks "what would you want from an open standard"):
- One master per product, many outputs.
- Lighter geometry with richer data.
- No yearly re-authoring for host versions.
- Download and specification attribution.
- Visible quality marks.

### A3. ETIM MC: separate the template from the product data

ETIM Modelling Classes, managed by Ketenstandaard and linked to IFC 4.3 and ETIM 10, standardise geometric parameters. This "allows BIM engineers to build generic parametric families while manufacturers can supply standardized data to make these generic models specific for their brand, series and type" ([2BA](https://www.2ba.nl/en/?p=672); [ETIM MC Guidelines 2.0](https://www.etim-international.com/wp-content/uploads/2026/01/ETIM-Modelling-Class-Guidelines-2.0.pdf)). Ports carry connection types. EN ISO 16757-5:2025 covers parametric geometry and IFC generation ([iTeh](https://standards.iteh.ai/catalog/standards/cen/2585126f-28a7-4a6e-9e8d-b87db67a0fc9/en-iso-16757-5-2025)). CADENAS claims more than 105 published MCs (vendor figure).

This split matters most for the runtime decision. Most manufacturer products are **one shared definition plus a table of values**. If the standard supports "definition + catalog of variants" as a core construct, most manufacturers never have to write logic, and the evaluator has far less to do.

### A4. Registry and package models worth copying

| System | What to copy | What to avoid |
|---|---|---|
| **crates.io** | Published versions are immutable. They can be *yanked* (hidden from new resolution) but not deleted, so existing lockfiles keep working **(from general knowledge, unverified here)**. Trusted publishing arrived around July 2025 **(secondary source)**. | Name squatting in a flat namespace. |
| **npm** | Sigstore-signed SLSA provenance that links a package to source and build, logged in Rekor ([GitHub blog](https://github.blog/security/supply-chain-security/introducing-npm-package-provenance/)). OIDC trusted publishing GA on 2025-07-31 ([changelog](https://github.blog/changelog/2025-07-31-npm-trusted-publishing-with-oidc-is-generally-available/)). Scoped names (`@vendor/x`). | Install scripts (code runs at install), mutable `latest` tags, early unpublish. |
| **OCI artifacts** | Content addressing by digest. Any compliant registry (Harbor, ECR, GHCR, Artifactory) can store non-image artifacts. The Referrers API attaches signatures and SBOMs to a digest ([Red Hat](https://www.redhat.com/en/blog/announcing-open-container-initiativereferrers-api-quayio-step-towards-enhanced-security-and-compliance); [Chainguard](https://edu.chainguard.dev/open-source/oci/what-are-oci-artifacts/)). | Registry support for referrers is uneven, so a fallback tag scheme is needed ([cosign bundle spec](https://www.github.com/bdehamer/cosign/blob/8b769d52d9022b3689ce58a5385de6015069f9b5/specs/BUNDLE_SPEC.md)). |
| **Conan** | Separates *recipe revision* from *package ID* (binary for a configuration) **(from general knowledge, unverified)**. The analogue here: definition version vs. baked-geometry cache keyed by parameter hash. | C++ build complexity. |
| **Onshape FeatureScript** | Each Feature Studio pins `import(path: "onshape/std/geometry.fs", version: "NNN.0")`. Old versions "continue to work just fine in perpetuity". Features "held back" to an older version make operations "emulate old behavior" ([FsDoc library](https://cad.onshape.com/FsDoc/library.html); [forum](https://forum.onshape.com/discussion/27625/featurescript-versions)). **This is the most important lesson: pin the evaluator/stdlib version per definition so geometry never silently changes.** | Mixed-version imports cause "Library version mismatch" errors ([forum](https://forum.onshape.com/discussion/20905/library-version-mismatch)), so define resolution rules up front. |
| **Houdini HDA** | `namespace::name::version` type names (e.g. `acme::Sop/copy::2.0`). Several versions loaded side by side so old scenes still cook ([SideFX docs](https://www.sidefx.com/docs/houdini/assets/namespaces.html)). | Two parallel versioning systems (legacy plus namespaced). Pick one. |
| **Rhino Yak / Food4Rhino** | Public server plus file/folder-based local package sources. SemVer accepted. Yanked versions still installable by exact version. Grasshopper "package restore" fetches missing plug-ins when a definition opens ([Yak docs](https://developer.rhino3d.com/guides/yak/what-is-yak/); [package restore](https://developer.rhino3d.com/guides/yak/package-restore-in-grasshopper)). | Two catalogues (Food4Rhino and Yak) that are not fully in sync ([forum](https://discourse.mcneel.com/t/yak-stats-for-packagemanager/86907/5)). |
| **Speckle** | Immutable versions: each push records time, author and source app. Versions can be diffed ([Speckle docs](https://docs.speckle.systems/workspaces/versions)). Object IDs are content hashes **(from general knowledge, unverified)**. Academic critique of insert/remove tracking ([TUM/TUHH](https://mediatum.ub.tum.de/doc/1754918/1754918.pdf)). | A platform rather than a format. Its data model changed in 2026.9, which shows the cost of not specifying it. |
| **Hypar** | Functions are versioned and published to a hosted registry. The NuGet SDK depends on SemVer ([NuGet](https://www.nuget.org/packages/Hypar.Functions)). I could not find registry semantics **(unverified)**. | Execution is hosted and server-side, so the logic is not portable. |
| **USD generative procedurals** | A prim names a procedural *type* and passes `primvars:` parameters. A resolving scene index evaluates it if the plug-in exists ([OpenUSD API](https://openusd.org/dev/api/class_usd_hydra_generative_procedural_a_p_i.html)). Honest model: "named procedural + params + must have plug-in". | Portability is only as good as plug-in availability. Without a baked fallback, a consumer without the plug-in sees nothing. |

### A5. Proposed distribution model

- **Identity:** `vendor/name@semver` plus a mandatory content digest (sha256 of the canonical JSON). Instances in an IFCX file reference the **exact** version and digest, never a range. Ranges are for authoring tools only, the way lockfiles work.
- **Transport:** a plain HTTPS static layout (`index.json` plus blobs by digest), so a manufacturer can host on any CDN, with an optional OCI artifact mapping for enterprises. No central registry is required, but one public index helps discovery.
- **Signatures and provenance:** a detached Sigstore bundle (or plain Ed25519/JWS for offline use) over the digest. Optional SLSA-style provenance for definitions built from source. The verification result should appear in the UI ("signed by Acme, verified") the way the BOS stamp does.
- **SemVer rules specific to object definitions** (my proposal):
  - *Major:* removing or renaming a parameter, changing units, narrowing allowed ranges, changing ports, or **any change in output geometry or properties for an input that was valid before**.
  - *Minor:* new optional parameters whose defaults reproduce old output, new variants in the catalog, new representations.
  - *Patch:* metadata, docs, translations, fixes that change output only for inputs that previously failed.
  - Treat geometry change as breaking, because placed instances drift otherwise. The conformance suite can check this mechanically: replay the previous version's golden cases against the new version.
- **Evaluator pinning:** each definition declares `evaluator: "ifcx-param/1.2"` (spec level plus stdlib version), as FeatureScript does. Implementations must keep old semantics available or refuse to evaluate. They must never re-evaluate silently with new semantics.
- **Deprecation and migration:** `deprecated: {since, replacedBy, message}` plus an optional **declarative migration**: a parameter mapping written in the same expression language (`newWidth = old.width * 1000`). Executable migration code is not allowed. Yank exists, delete does not.
- **Always ship baked geometry.** Every placed instance carries its evaluated representation plus the parameter values and the definition reference. A consumer that cannot or will not evaluate still gets correct geometry. This is what makes the USD-procedural model safe, and it lets IFC4-only tools take part.
- **Licensing:** an SPDX expression field (`license: "CC-BY-4.0"` or `LicenseRef-Acme-EULA` with a URL). The standard should also *require* a separate grant for **baked instances embedded in project deliverables**, since NBS-style "non-transferable" terms leave it unclear whether a model handed to a client may contain the object **(legal interpretation, unverified)**. Attribution fields: manufacturer, GTIN/ETIM class, and a spec-link URL for the download-to-specification attribution manufacturers want.

---

## Part B: Evaluation runtime

### B1. Requirements

1. **Portable and specifiable.** A second team must be able to build a conforming evaluator from the spec text and a test suite, in Rust, C#, Python or C++, not only in ifc-lite.
2. **Safe for untrusted content in a browser.** No I/O, bounded CPU and memory, no access to the host DOM or network.
3. **Deterministic.** The same inputs give the same parameters exactly and the same geometry within a stated tolerance, across engines and CPUs.
4. **Toolable.** Static analysis (dependencies, types, units, cost), good error messages, authorable by content creators who know Revit formulas rather than programming.
5. **Fast** enough to re-evaluate interactively while dragging a parameter, for thousands of instances.

### B2. Floating point determinism: what is achievable

- IEEE 754 `+ − × ÷ sqrt` are correctly rounded, so they are bit-reproducible if evaluation order is fixed and no FMA contraction or extended precision is used. Wasm core arithmetic follows this. JS `Number` arithmetic is also IEEE binary64 **(standard knowledge)**.
- **Transcendentals are not reproducible in JavaScript.** ECMAScript lists `sin, cos, tan, exp, log, pow, atan2, hypot, cbrt…` as *implementation-approximated*. The fdlibm recommendation is only an informative note ([esdiscuss](https://esdiscuss.org/topic/es6-accuracy-of-special-functions); [stdlib on dev.to](https://dev.to/stdlib/whose-maths-is-it-knc)). Engines differ in the last bits ([Mozilla bug 531915](https://bugzilla.mozilla.org/show_bug.cgi?id=531915)). A physics library saw simulations diverge between Node and Chrome for this reason ([Codeberg issue](https://codeberg.org/perplexdotgg/bounce/issues/8)). An evaluator that calls `Math.sin` therefore cannot claim cross-browser bit-equality.
- **Wasm:** NaN bit patterns are nondeterministic. The Wasm spec defines a *deterministic profile* that removes this ([spec profiles appendix](https://webassembly.github.io/spec/core/appendix/profiles.html)). Relaxed SIMD is nondeterministic outside that profile ([nondeterminism doc](https://www.webassembly.org/docs/nondeterminism/)). Wasmtime offers NaN canonicalisation plus fuel for deterministic execution ([Wasmtime docs](https://docs.wasmtime.dev/examples-deterministic-wasm-execution.html)). Browsers do not expose NaN canonicalisation, so in a browser a module must avoid observing NaN bits. A libm compiled *into* the module makes transcendentals deterministic, because they become ordinary arithmetic.
- **Recommendation for the spec:**
  - Scalar parameter results must be exact. Specify a fixed library of elementary functions with either a reference implementation (a vendored portable libm, or correctly rounded functions in the style of CORE-MATH **(unverified as a fit)**) or a stated ULP bound, and compare scalar conformance results within that bound.
  - Geometry conformance is always within tolerance (e.g. 1e-6 m and a Hausdorff bound on tessellation), never bit-exact, because downstream kernels (OCCT, Manifold, ifc-lite's Rust kernel) differ.
  - Use integer or decimal millimetres for dimensional parameters where possible **(design suggestion)**.

### B3. Candidates

**Declarative expression languages**

- **CEL (Common Expression Language).** Formally specified, "non-Turing complete", linear time, mutation-free. The spec gives time and space complexity per construct so that untrusted expressions can be contained ([cel-spec](https://github.com/cel-expr/cel-spec)). cel-go provides static `EstimateCost` ([pkg.go.dev](https://pkg.go.dev/cel.dev/cel-go/cel@v0.33.4)). Google ships Go, C++ and Java implementations. JS has community implementations of mixed maturity: @marcbachmann/cel-js covers "most of the spec" without cost estimation ([npm](https://www.npmjs.com/package/@marcbachmann/cel-js)), and ChromeGG's notes error mismatches with cel-go. Kubernetes uses it for admission policies **(general knowledge)**. Fit: excellent semantics (typed, total, bounded, conformance tests in the spec repo **(unverified that they cover everything needed)**). Gaps: C-like syntax unfamiliar to Revit users, no units of measure, no geometry.
- **Revit formula grammar.** Familiar to the largest author base: `if()`, `and/or/not`, `round/roundup/rounddown`, trig, case-sensitive names, unit-aware. No `<=` or `>=`, so users write `not(a>b)` ([Autodesk help](https://help.autodesk.com/cloudhelp/2025/ENU/Revit-Model/files/GUID-B37EA687-2BDF-4712-9951-2088B2A8E523.htm); [Evolve guide](https://help-electrical.evolvemep.com/article/638eqfaxb2-revit-formulas-for-everyday-usage)). Not formally specified, with rounding edge cases (`.5`) that community guides disagree on. Good as **surface-syntax inspiration**, not as a normative definition.
- **Excel / OpenFormula.** OpenFormula is an actual standard (ODF 1.2 Part 2, ISO/IEC 26300-2:2015) defining types, syntax and semantics of recalculated formulas ([ISO](https://www.iso.org/standard/66375.html); [Wikipedia](https://wikipedia.com/wiki/OpenFormula)). It shows a spreadsheet formula language *can* be standardised. It also shows the cost: hundreds of functions, legacy quirks (1900 leap year), and Microsoft never adopted it. Borrow its approach (typed values, error values, explicit coercion rules) and keep the function set small.
- **JSONLogic.** JSON-native AST and trivially sandboxable, but implementations have drifted on truthiness, array flattening and single-argument handling, enough that a community effort now exists to re-specify it ([lightrun summary](https://lightrun.com/answers/jwadhams-json-logic-js-consistent-language-independent-logic); [json-logic-rb](https://www.ruby-toolbox.com/projects/json-logic-rb)). This is the warning case: **a language defined by its JS reference implementation drifts.** Its useful idea is storing the *parsed AST* as JSON, which IFCX could adopt for whatever language is chosen.
- **JSONata.** Powerful JSON query/transform, specified by the jsonata-js reference. Ports in Go and Rust measure conformance against the reference test suite (e.g. 1258/1258 claimed by jsonata-core, [docs.rs](https://docs.rs/crate/jsonata-core/2.1.0/source/README.md); gnata, [GitHub](https://github.com/RecoLabs/gnata)). A good model for conformance testing. It is Turing-complete through recursion and higher-order functions, so it needs metering, and it is aimed at data reshaping, not engineering formulas.

**Sandboxed scripting**

- **QuickJS in Wasm** (quickjs-emscripten). Memory limit, stack limit and interrupt handler for deadlines. Separate runtimes or modules for isolation ([README](https://github.com/justjake/quickjs-emscripten)). The project does not claim containment of hostile code, so test it **(unverified)**. Authors know JS. When the interpreter runs as one pinned Wasm binary with its own libm, results are deterministic across hosts. But the normative definition then becomes "ECMAScript as implemented by QuickJS build X", which another team cannot reimplement except by shipping the same binary. **Use it as an authoring route that compiles to the Wasm escape hatch, not as the normative layer.**
- **Wasm core modules.** Fully specified (W3C), with many independent engines (V8, SpiderMonkey, JSC, Wasmtime, Wasmer, wazero, wasm3). Deterministic profile, NaN/SIMD caveats above. Fuel metering in Wasmtime. In browsers, use instruction-count instrumentation (rewrite the module to decrement a counter) or a Worker plus `terminate()` for wall-clock limits **(standard practice, unverified for a specific tool)**. With no imports it has no ambient authority. Spec-able only at the ABI level: you specify the calling convention and the deterministic subset, not the logic.
- **Wasm components / WASI.** WIT interfaces give typed, language-neutral ABIs. WASI 0.3 was ratified in June 2026 ([wasi.dev](https://wasi.dev/releases/wasi-p3); [Bytecode Alliance](https://bytecodealliance.org/articles/WASI-0.3)). No browser ships native component support yet. Component Model 1.0 needs two browser engines ([roadmap](https://bytecodealliance.org/articles/the-road-to-component-model-1-0)). jco transpiles components to core Wasm plus JS glue, but browser support is labelled experimental, and the default preview2-shim grants filesystem, environment and network access unless restricted ([jco README](https://unpkg.com/@bytecodealliance/jco@1.24.6/README.md); [preview2-shim](https://cdn.jsdelivr.net/npm/@bytecodealliance/preview2-shim@0.17.9/README.md)). Use WIT to *describe* the escape-hatch interface, and accept a core module with a fixed C ABI as the v1 binary format. Revisit when components ship natively.
- **Starlark.** Specified as "deterministic and hermetic": no filesystem, network or clock. Three implementations (Java/Bazel, Go, Rust from Meta), with known string-encoding divergences between them ([spec](https://github.com/bazelbuild/starlark); [Wikipedia](https://en.wikipedia.org/wiki/Starlark)). Python-like, which is friendly to computational designers. Recursion is banned and loops only iterate over finite collections **(from spec, general knowledge)**. Missing: a mature browser implementation (starlark-rust to Wasm is plausible **(unverified)**) and a cost model. It is the best scripting option *as a spec*, but adoption outside build systems is thin.
- **Lua** (Fengari, wasmoon). Small and embeddable, with a reference manual but no conformance suite or determinism guarantees. Gas limits come via debug hooks **(general knowledge)**. Little AEC traction. Low priority.
- **Python via Pyodide.** Huge toolability and AEC familiarity (Dynamo/pyRevit users). But it needs a multi-megabyte runtime download and slow startup **(size and timing unverified)**, CPython semantics are the spec, determinism depends on the libm in the build, and sandboxing must be built on top. Reasonable for *authoring tools* and offline generators, wrong for per-instance evaluation in a viewer.

**Dataflow graphs**

- **glTF KHR_interactivity.** Behavior graphs of declared node types (operations, events, flow, math), JSON-pointer access to asset properties, and a declaration table so graphs can reference nodes from companion extensions, which "degrade to no-ops" when unsupported. Graphs "can be constrained to prevent infinite loops". Submitted for ratification on 2026-07-16, with implementations in Babylon.js, UnityGLTF, Android XR and the Khronos sample viewer ([Khronos PR](https://www.khronos.org/news/press/gltf-interactivity-extension-submitted-for-ratification); [spec draft](https://github.com/KhronosGroup/glTF/blob/interactivity/extensions/2.0/Khronos/KHR_interactivity/Specification.adoc)). **The best existing precedent for specifying an open, multi-implementation node graph in JSON.** Copy its structure: a node-type catalogue with typed sockets, declarations with fallback, and JSON-pointer bindings. Its event-driven, stateful flow model is for interaction, not geometry, so use only the pure, stateless value subset.
- **Grasshopper.** Huge AEC mindshare, but the GH file is defined by its implementation and components are plug-in DLLs. Learn the UX, not the format.
- **Houdini HDA / PDG.** Strong at procedural generation and versioning (see A4), but closed and evaluated only by Houdini. USD procedurals have the same problem (A4).

**Constraint solvers**

- **FreeCAD planegcs**: a Wasm port, `@salusoft89/planegcs`, offers DogLeg, LM, BFGS and SQP, with B-splines still WIP. Licensing is confusing: npm lists MulanPSL-2.0 while the PyPI bindings say LGPL-2.1+ per FreeCAD ([GitHub](https://github.com/Salusoft89/planegcs); [PyPI](https://pypi.org/project/planegcs/)).
- **SolveSpace libslvs** is GPL-3. There are Rust bindings (`slvs`) and only forks of Emscripten builds ([docs.rs](https://docs.rs/crate/slvs/latest/source/solvespace/README.md); [solver-shootout](https://github.com/akauppi/solver-shootout)).

Numeric solvers depend on the initial guess and iteration order. Two conforming implementations can converge to different valid solutions, such as a flipped arc or the other root. A solver result therefore cannot be normative. Use solvers at *authoring* time, then store the solved result as explicit formulas or baked values. If runtime solving is allowed at all, it should be an optional profile whose output must also be baked, and which carries a "hint" solution to start from **(design reasoning, unverified in practice)**. Most manufacturer products (ETIM MC style) need no runtime solver: they are dimension tables plus formulas.

### B4. Comparison

Scores: H/M/L, my judgement from the sources above.

| Option | Portability (2nd impl) | Spec-ability | Determinism | Safety | Toolability | Perf (browser) |
|---|---|---|---|---|---|---|
| Typed expression language (CEL-like semantics, formula-like syntax, JSON AST) | H | H | H (given fixed math lib) | H (total, cost-bounded) | M-H | H |
| Declarative op graph (KHR_interactivity-style, pure subset) | H | H | H for scalars, tolerance for geometry | H | H (graph UIs) | H |
| Core Wasm module, no imports, deterministic profile | H (many engines) | M (ABI only; logic opaque) | H if NaN-bit-free and libm inside | H with metering | M (any language) | H |
| Wasm components (WIT) | M today (no native browser support) | H for interfaces | as core Wasm | H if shim locked down | M | M (glue overhead **unverified**) |
| Starlark | M (3 impls, none browser-first) | H | H | H | M | M **(unverified)** |
| QuickJS-in-Wasm | L as a spec, H as a pinned binary | L | H if pinned binary | M-H (limits exist; not audited) | H | M |
| JSONata | M (ports via test suite) | M (reference-defined) | M | M (needs metering) | M | M-H |
| JSONLogic | M | L (drift) | M | H | L for authors | H |
| Lua | M | M | M | M | M | M |
| Pyodide | L | L | M | M (needs work) | H | L (startup) |
| Runtime constraint solver | L | L | L (multiple valid solutions) | M | H | M |

### B5. Ranked recommendation

1. **Core (normative, required): a typed, total expression language plus a declarative geometry-operation graph, stored as a JSON AST in IFCX.**
   - Semantics modelled on CEL: no unbounded loops or recursion, only bounded comprehensions, static types including **units of measure**, a cost model checked at load time, and errors as values.
   - Revit/Excel-like surface syntax (`if()`, `and()`, `round()`, with real `<=`) so authors used to spreadsheet-style formulas can transfer skills.
   - A small fixed function library with a reference implementation and ULP bounds.
   - The geometry graph references a versioned catalogue of operations (profile, extrude, sweep, revolve, boolean, array, mapped item, port), each specified in terms that already exist in IFC (IfcExtrudedAreaSolid and so on), with KHR_interactivity-style declarations so unknown ops degrade to the baked fallback.
   - A variant catalogue (ETIM MC style) is a first-class table, so most manufacturer content is data only.
   - Why first: it is the only option a second team can implement from text alone, and both static analysis (cost, dependencies, units) and safety follow from the language design rather than from a sandbox.
2. **Required companion: baked representations and a conformance suite.** Every instance carries evaluated geometry. Every definition ships golden cases (inputs, expected scalars, expected geometry within tolerance). The suite is what makes the language portable (the JSONata ports show this works, and JSONLogic shows what happens without it).
3. **Optional escape hatch (profile "ext"): a core Wasm module with no imports.**
   - Fixed ABI: canonical JSON or CBOR parameters in, IFCX geometry fragment out.
   - Deterministic-profile subset: no relaxed SIMD, no observable NaN bits, libm compiled in.
   - Declared memory cap and an instruction-count budget (fuel) that the host enforces by instrumentation. Runs in a Worker.
   - Signed and content-addressed. WIT used only as the interface description.
   - Authors can produce it from Rust, C, AssemblyScript, or JS via QuickJS compiled into the module **(that toolchain is unverified)**.
   - Consumers may decline to run it and fall back to baked geometry. Viewers should ask the user before running unsigned or unknown-publisher modules.
   - Why optional: an opaque module cannot be statically checked or reimplemented, only executed. It is a release valve for genuinely algorithmic content (stairs, façade panelisation), not the default.
4. **Authoring-only tools (outside the standard):** constraint solvers (planegcs), Python/Pyodide, Grasshopper-style editors. All of them emit level 1 artefacts.
5. **Not recommended as normative:** JSONLogic (drift), JSONata (data-reshaping oriented, reference-defined), Lua, Pyodide, runtime constraint solving, Wasm components until browsers ship them natively.

Starlark would be a credible alternative to the Wasm escape hatch if the community prefers source-level scripts. It is specified, hermetic and deterministic, but lacks a browser implementation and a cost model today. I would revisit it if a maintained Wasm build appears **(unverified)**.

### B6. Security model for untrusted manufacturer content

- **Level 1 content is data.** A conforming evaluator interprets an AST with a load-time cost bound and no host functions beyond the pure stdlib. The attack surface is the parser and evaluator. Fuzz them, as cel-go and Wasmtime do **(general practice)**.
- **Level 3 modules:**
  - No imports, so they have no I/O capability by construction.
  - Memory capped through the module's declared max.
  - CPU capped by fuel or instrumentation plus Worker termination.
  - Output schema-validated before it reaches the scene. Geometry size is capped too, to stop triangle bombs.
- **Supply chain:** digest pinning, Sigstore or JWS signatures, publisher identity shown in the UI, and an organisation allowlist (the way enterprises curate Content Catalog). Instances in a received model only refer to definitions by digest. A tampered definition fails verification and the baked geometry is used.
- **Never** evaluate content with `eval`/`new Function` or in the main JS realm. Do not adopt jco's default preview2-shim without restricting it.

---

## Keep

- **Template plus catalog split** (ETIM MC): most manufacturer products are a generic definition plus a value table. Make that first-class.
- **Exact-version plus digest references** from instances, immutable releases, yank-not-delete (crates.io, Yak).
- **Evaluator/stdlib version pinned per definition**, old semantics retained (Onshape FeatureScript, Houdini side-by-side versions).
- **Always-baked fallback geometry** next to parameters, so non-evaluating consumers still work (lesson from USD procedurals).
- **A total, typed, cost-bounded expression language** (CEL semantics) with **units**, familiar formula syntax, stored as a JSON AST.
- **A KHR_interactivity-style declared node catalogue** with graceful degradation for unknown ops.
- **A shared conformance suite with golden cases** as the definition of correctness (JSONata ports; the JSONLogic counterexample).
- **Sigstore-style signatures and provenance**, publisher identity visible like the NBS BOS mark.
- **Static HTTPS index plus optional OCI mapping**, no mandatory central registry.
- **A geometry-changing edit counts as a breaking SemVer change**, checked mechanically by replaying old goldens.

## Avoid

- Any language defined only by its JS reference implementation (JSONLogic drift).
- `Math.sin` and other implementation-approximated JS functions in a normative evaluator.
- Runtime constraint solving as normative behaviour (multiple valid solutions, initial-guess dependence).
- Turing-complete scripting as the default layer. Keep it behind an opt-in, signed, metered profile.
- Pyodide or other heavyweight runtimes for per-instance evaluation in viewers.
- Depending on Wasm components in browsers before native support. Don't use jco's default WASI shim at all.
- Version ranges in placed instances, mutable tags, or deletable releases.
- Copyleft solver code (SolveSpace GPL-3) inside the reference evaluator, if permissive licensing matters to adopters.
- Licence terms that leave unclear whether baked objects may travel inside project deliverables.

## Open questions for the standard's author

1. Units: are they part of the expression type system (preventing mm+m errors at load time), or stored as metadata only?
2. Scalar determinism: bit-exact with a mandated reference libm, or ULP-bounded? Which elementary functions are in v1?
3. Is the geometry op catalogue defined as IFC geometric entities (so baked output is plain IFC), or as its own kernel-level ops?
4. Should Level 3 (Wasm) be in v1 at all, or deferred until the declarative core has proven what it cannot express?
5. Who runs the public index and signing root? A foundation (buildingSMART?), ifc-lite, or federated manufacturer hosting only?
6. What is the minimal licence grant every published definition must make for baked instances in project files?
7. How are ETIM MC classes, bSDD properties and NBS-style property precedence bound to parameters: by URI reference, or by copied definitions?
8. Migration: is a declarative parameter mapping enough, or do some upgrades need geometry-aware migration (e.g. port renames that affect connected systems)?
9. Should download/specification telemetry be in scope (manufacturers value it), and how does that square with privacy in a client-side toolkit?
10. How far should formula rounding and unit semantics follow the spreadsheet-style formulas authors already know?
