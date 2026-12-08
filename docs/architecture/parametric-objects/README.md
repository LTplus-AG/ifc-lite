# Parametric objects (moved)

The parametric object format for IFCX now lives in
[LTplus-AG/ifcx-param](https://github.com/LTplus-AG/ifcx-param):

- the proposal, specification, IFC4 export mapping, implementation and delivery plans, review
  log, research notes and examples, under `docs/`;
- the ADRs, under `docs/adr/`, with the implementation ADRs about ifc-lite (0019 to 0021) in
  `docs/adr/implementation/`;
- the reference evaluator, formerly `rust/param` (`ifc-lite-param`), now the `ifcx-param` crate.

ifc-lite keeps the integration work only, such as the RFC 8785 canonicaliser in
`packages/ifcx/src/param/` and its copy of the RFC 8785 vectors in `tests/vectors/jcs/`.
