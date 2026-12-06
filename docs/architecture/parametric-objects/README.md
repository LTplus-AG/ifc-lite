# Parametric objects (moved)

The parametric object format for IFCX now lives in its own repository,
[LTplus-AG/ifcx-param](https://github.com/LTplus-AG/ifcx-param). It moved there on 2026-12-05.

What moved:

- The proposal, specification, IFC4 export mapping, implementation plan, delivery plan and
  review log: [`docs/`](https://github.com/LTplus-AG/ifcx-param/tree/main/docs).
- The ADRs, including the implementation ADRs about ifc-lite (0019 to 0021):
  [`docs/adr/`](https://github.com/LTplus-AG/ifcx-param/tree/main/docs/adr).
- The research notes and worked examples:
  [`docs/research/`](https://github.com/LTplus-AG/ifcx-param/tree/main/docs/research) and
  [`docs/examples/`](https://github.com/LTplus-AG/ifcx-param/tree/main/docs/examples).
- The reference evaluator, formerly `rust/param` (`ifc-lite-param`), now the `ifcx-param` crate:
  [`rust/param/`](https://github.com/LTplus-AG/ifcx-param/tree/main/rust/param).

ifc-lite keeps the integration work only, such as the RFC 8785 canonicaliser in
`packages/ifcx/src/param/` and its shared vectors in `tests/vectors/jcs/`.
