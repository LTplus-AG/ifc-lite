# Fixture notices

## issue_14136_slab_parts.ifc

- Source: written for this repository, as the regression model for #14136. Every record is synthetic.
- Not taken from the model in that issue or from the reduced file its reporter published.
- Used by `rust/processing/tests/issue_14136_slab_parts_openings.rs`, which describes the geometry and gives the reference volumes.

## issue_14136_enclosed_formers_a.ifc, issue_14136_enclosed_formers_b.ifc

- Source: written for this repository, as regression models for #14136. Every record is synthetic.
- No record is taken from the model in that issue or from the reduced file its reporter published. The dimensions are as in that public file (a 400 mm slab, void formers of 500 x 500 x 212 mm at the same depth); the layout is our own.
- Used by `rust/processing/tests/issue_14136_enclosed_formers.rs`, which describes the geometry and gives the reference volumes.
