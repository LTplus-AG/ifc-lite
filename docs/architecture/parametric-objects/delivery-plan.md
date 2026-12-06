# ifcx-param delivery plan to v1.3

Status: draft, December 2026. This plan says what is built, in which order, and how each
piece is checked. The scope of each milestone is in the [implementation plan](implementation.md#milestones);
this file does not repeat it. W0.1 is written and awaits merge with W0.2; nothing else has started.

## How work is done

Every work package (WP) below is one pull request against `main`, unless it says otherwise.

1. **Brief.** The maintainer writes a brief: the WP, the spec sections it implements, the gates
   from the implementation plan, the files it may touch.
2. **Build.** One builder builds it on its own branch. WPs marked *core* (language, evaluator,
   hashing, normative text) need the most care; *routine* WPs are plumbing, probes, tests
   against a fixed spec, and docs.
3. **Independent review.** A reviewer who has not seen the build reviews the diff against the
   brief and the spec. The maintainer fixes small findings.
4. **Pre-flight.** A simplification pass, then a correctness review, on the exact commit.
5. **Publish.** The PR opens ready for review, with the gates' output in its description.
6. **Merge.** Once every check is genuinely green (a skipped or rate-limited bot review is not a
   pass), the orchestrator adds the `mergify-trial` (or `queue`) label and the merge queue (`apps/queue-bot`) squash-merges, on
   Louis's standing authorisation of 2026-12-04 for the PRs in this plan. The repository refuses
   admin merges.

A WP is done when its PR is merged and its milestone's exit criterion, if it is the last WP of the
milestone, has been run and recorded. "Built" without the gate output does not count.

At most four WPs are built at once. Each milestone has one tracking issue with the `ready`
label; its PRs close or reference it.

## Where the normative text goes

M0 writes the normative text in parallel. Many builders editing `spec-sketch.md` at once would
collide, so each M0 deliverable gets its own file under `spec/` (proposed), and
`spec-sketch.md` links to it and shrinks as sections move.

## Waves

A wave starts when the WPs it depends on are merged. WPs in one wave run in parallel.

### Wave 0: settle the spec (now)

| WP | What | Kind or owner | Depends on |
|---|---|---|---|
| W0.1 | Write the 2026-12-04 decisions into the docs (written) | core | none |
| W0.2 | Docs PR 12625 out of draft and merged | maintainer | W0.1 |
| W0.3 | Ask the IFCX group the procedural-geometry question and record the answer in ADR 0005 | author | none |

### Wave 1: M0, specification and foundations

| WP | What (M0 deliverable number) | Kind or owner | Depends on |
|---|---|---|---|
| W1.1 | ISO 16757 comparison (0), from public previews only and marked partial | core | W0.2 |
| W1.2 | Maths library experiment and ADR 0004 record (1) | core | W0.2 |
| W1.3 | Wire schemas and core schema (2) | core | W0.2 |
| W1.4 | Grammar and lowering (3) | core | W0.2 |
| W1.5 | Type and numeric annex, builtin catalogue (4, 5) | core | W1.4 |
| W1.6 | Value resolution, evaluation order and diagnostics (6, 7) | core | W1.3 |
| W1.7 | Op catalogue with the mesh op, transforms, identity fixtures (8, 9) | core | W1.3 |
| W1.8 | Hash preimages, record schema, worked vectors, limits (10, 11, 12) | core | W1.6, W1.7 |
| W1.9 | RFC 8785 canonicaliser in Rust and TypeScript (13) | routine | none |
| W1.10 | Kernel `union` budget trip test (14) | routine | none |
| W1.11 | Settable-attribute allowlist (15) | routine | W0.2 |
| W1.12 | PR m0a: `rust/param` skeleton and publish plumbing | routine | none |
| W1.13 | PR f: IFCX load probe | routine | none |
| W1.14 | PR a: shared async finalize in `packages/ifcx` | routine | W1.13 (for before numbers) |
| W1.15 | PRs m0b to m0e: parser, units and types, maths library, conformance runner | core | W1.4, W1.5, W1.2, W1.12 |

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

## Work only the author can do

| Item | Needed by |
|---|---|
| IFCX group question on procedural geometry | before a formal submission; the record schema does not wait on it ([ADR 0005](adr/0005-geometry-ops-emit-procedural-tier.md)), and a "yes" after W1.8 reopens the W1.8 record schema and worked vectors |
| Three ETIM MC classes picked by a third party; until then M1b uses three provisional classes, marked as such | before v1.0 is announced |
| Legal review of the output grant | first published definitions, M1b |
| Contact with ISO/TC 59/SC 13/WG 11 | before any submission |

## Size

The implementation plan estimates 9,000 to 11,000 lines for the [M0.5 PR list](implementation.md#m05-pull-requests). M0 to M4 is on the order
of 70 PRs. There is no calendar.
