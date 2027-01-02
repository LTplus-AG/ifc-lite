# ifc-lite-processing

Native IFC processing pipeline for Rust: geometry meshing, unit resolution, RTC coordinate rebasing, aggregate opening cuts, styles, streaming sinks, and full data-model extraction.

## Quick Start

Run `process` inside `run_on_geometry_pool` so Rayon jobs execute on the large-stack geometry worker pool:

```rust
use ifc_lite_processing::{
    process, run_on_geometry_pool, ProcessingRequest, TessellationQuality,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bytes = std::fs::read("model.ifc")?;
    let request = ProcessingRequest::full_pass().quality(TessellationQuality::High);
    let result = run_on_geometry_pool(|| process(&bytes, &request, &mut ()))?;
    println!("Meshes: {}", result.meshes.len());
    Ok(())
}
```

## Extracting Properties, Quantities, and Spatial Structure

```rust
use ifc_lite_processing::data_model::{
    extract_data_model_with, DataModelEntities, DataModelOptions,
};

let extracted = extract_data_model_with(
    &bytes,
    DataModelOptions::for_entities(DataModelEntities::Rooted),
);
assert!(extracted.model.refused.is_none());
println!(
    "{} rooted entities, {} property sets",
    extracted.model.entities.len(),
    extracted.model.property_sets.len(),
);
```

## Features and Build Notes

- Default features enable `native-result-cache` and `ifczip` (`unwrap_ifczip`, pulling `zip`). Set `default-features = false` if you only process plain STEP `.ifc` bytes and do not need the on-disk result cache.
- Always build with a release profile (`--release`, or `--profile server-release` inside the `ifc-lite` workspace when unwinding panics must be caught).
- For large models on multi-core machines, the `ifc-lite` server and C library pair this crate with `mimalloc` as the global allocator.

## License

MPL-2.0
