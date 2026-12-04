# ifcx-param delivery plan to v1.3

Status: draft, December 2026. This plan says who builds what, in which order, and how each
piece is checked. The scope of each milestone is in the [implementation plan](implementation.md#milestones);
this file does not repeat it. Nothing here has started.

## How work is done

Every work package (WP) below is one pull request against `main`, unless it says otherwise.

1. **Brief.** The orchestrator (the main Claude session) writes a brief: the WP, the spec
   sections it implements, the gates from the implementation plan, the files it may touch.
2. **Build.** One delegate builds it in its own worktree. Opus for language, evaluator, hashing
   and normative text; Sonnet for plumbing, probes, tests against a fixed spec, and docs.
3. **Independent review.** A fresh delegate that has not seen the build reviews the diff against
   the brief and the spec. The orchestrator fixes small findings itself.
4. **Pre-flight.** `/simplify`, then `/code-review`, on the exact commit; then the stamp.
5. **Publish.** The PR opens as a draft with the gates' output in its description.
6. **Merge.** The orchestrator squash-merges with `--admin` once every check is genuinely green
   (a skipped or rate-limited bot review is not a pass), on Louis's standing authorisation of
   2026-12-04 for the PRs in this plan.

A WP is done when its PR is merged and its milestone's exit criterion, if it is the last WP of the
milestone, has been run and recorded. "Built" without the gate output does not count.

At most four delegates run at once. Each milestone has one tracking issue with the `ready`
label; its PRs close or reference it.

## Where the normative text goes

M0 writes the normative text in parallel. Many delegates editing `spec-sketch.md` at once would
collide, so each M0 deliverable gets its own file under `spec/` (proposed), and
`spec-sketch.md` links to it and shrinks as sections move. The seam is one file per deliverable;
a caller (an implementer) learns one file per topic.

## Waves

A wave starts when the WPs it depends on are merged. WPs in one wave run in parallel.

### Wave 0: settle the spec (now)

| WP | What | Who | Depends on |
|---|---|---|---|
| W0.1 | Round 18: write the 2026-12-04 decisions into the docs (one IFCX question left, mesh op, round `cutOut`, accessory GTIN, length lists and steps, structured electrical ports, CC BY 4.0, publisher keys in the v1.2 and v1.3 examples) | Opus | none |
| W0.2 | Docs PR 12625 out of draft and merged | orchestrator | W0.1 |
| W0.3 | Ask the IFCX group the procedural-geometry question | Louis | W0.1 |

### Wave 1: M0, specification and foundations

| WP | What (M0 deliverable number) | Who | Depends on |
|---|---|---|---|
| W1.1 | ISO 16757 comparison (0), from public previews only and marked partial | Opus | W0.2 |
| W1.2 | Maths library experiment and ADR 0004 record (1) | Opus | W0.2 |
| W1.3 | Wire schemas and core schema (2) | Opus | W0.2 |
| W1.4 | Grammar and lowering (3) | Opus | W0.2 |
| W1.5 | Type and numeric annex, builtin catalogue (4, 5) | Opus | W1.4 |
| W1.6 | Value resolution, evaluation order and diagnostics (6, 7) | Opus | W1.3 |
| W1.7 | Op catalogue with the mesh op, transforms, identity fixtures (8, 9) | Opus | W1.3 |
| W1.8 | Hash preimages, worked vectors, limits (10, 11, 12) | Opus | W1.6, W1.7 |
| W1.9 | RFC 8785 canonicaliser in Rust and TypeScript (13) | Sonnet | none |
| W1.10 | Kernel `union` budget trip test (14) | Sonnet | none |
| W1.11 | Settable-attribute allowlist (15) | Sonnet | W0.2 |
| W1.12 | PR m0a: `rust/param` skeleton and publish plumbing | Sonnet | none |
| W1.13 | PR f: IFCX load probe | Sonnet | none |
| W1.14 | PR a: shared async finalize in `packages/ifcx` | Sonnet | W1.13 (for before numbers) |
| W1.15 | PRs m0b to m0e: parser, units and types, maths library, conformance runner | Opus | W1.4, W1.5, W1.2, W1.12 |

M0 exit: the [M0 criteria](implementation.md#milestones), run and recorded.

### Wave 2: M0.5, vertical slice

PRs b0, b, c, d, e, h from the [M0.5 list](implementation.md#m05-pull-requests), in that order;
c runs beside b.

### Wave 3: M1a, core

M1a is the largest milestone (XL + L). Split into about eight PRs, each with its slice of the
record suite: definitions and values; schemas and generated schemas; `use` and materials; `when`
and `switch`; hashes and stamp dependencies; baked bodies and stale handling; resolution, trust and
resource profile; ifc-lite viewer integration (`unverified` status, type classes).

### Wave 4: M1b and M1c in parallel, then M1d

| Lane | Milestone | Blocked on |
|---|---|---|
| Catalog | M1b: tables, packages, ports, envelopes, ETIM importer, batch CLI | legal review of the output grant before definitions are published |
| Runtime | M1c: binding graph, cache, CRDT merge, instancing | nothing outside the repo |
| Export | M1d: IFC4 and IFC4.3 export, flex panel, npm package and wheel; **v1.0 announced** | M1b |

### Waves 5 to 7: v1.1, v1.2, v1.3

M2 (v1.1), M3 (v1.2) and M4 (v1.3) follow the implementation plan in order. Each starts with
its own normative-text WPs for the constructs that release adds, as in wave 1. M4 ends with
`param-ts` at record-level parity and a report of what the core cannot express.

M5 (index, signing, IFC2x3, node graph) is outside this plan.

## Work only Louis can do

| Item | Needed by |
|---|---|
| IFCX group question on procedural geometry | before W1.7 freezes the record schema |
| Three ETIM MC classes picked by a third party; until then M1b uses three provisional classes, marked as such | before v1.0 is announced |
| Legal review of the output grant | first published definitions, M1b |
| Contact with ISO/TC 59/SC 13/WG 11 | before any submission |

## Size

The implementation plan estimates 9,000 to 11,000 lines for M0.5 alone. M0 to M4 is on the order
of 70 PRs. There is no calendar.
