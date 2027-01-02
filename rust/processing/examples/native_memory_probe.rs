// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Phase memory attribution on Linux and macOS (#13918, #16045). Start a fresh
//! process per mode.
//! Usage: native_memory_probe model.ifc full|batched|stream [read|map]
//! `read` (the default) copies the file onto the heap, `map` opens it with
//! `MappedSource`. Do not change the model while a `map` run is going.
//! Emits JSON lines. The peak is the process high-water mark since launch. RSS
//! includes allocator retention and the resident pages of a mapped file. See
//! `phases.rs` for the counters that leave the file pages out. The array totals count positions, normals
//! and indices delivered across all batches, including those already dropped.
//! `largestBatchBytes` covers one on_batch slice. Multiple slices from a
//! job chunk can be alive at the same time.
//! Hashing runs inside the sink, so use perf_probe for elapsed measurements.
//! `full` retains one chunk. `batched` and `stream` use the same 50-job
//! chunks, with only `batched` retaining the meshes in the final result.

#[path = "perf_probe/fingerprint.rs"]
mod fingerprint;
#[path = "native_memory_probe/phases.rs"]
mod phases;
#[path = "native_memory_probe/products.rs"]
mod products;

use ifc_lite_processing::{process, MappedSource, ProcessingRequest};
use serde_json::json;
use std::error::Error;

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let (path, mode, open) = match args.as_slice() {
        [path, mode] => (path, mode, "read"),
        [path, mode, open] => (path, mode, open.to_str().unwrap_or_default()),
        _ => return Err("Usage: native_memory_probe model.ifc full|batched|stream [read|map]".into()),
    };
    let request = match mode.to_str() {
        Some("full") => ProcessingRequest::full_pass(),
        Some("batched") => ProcessingRequest::default().retain_meshes(true),
        Some("stream") => ProcessingRequest::streaming(),
        _ => return Err("Expected full, batched or stream".into()),
    };
    if !phases::SUPPORTED {
        return Err("native_memory_probe requires Linux or macOS".into());
    }
    phases::sample("start");
    let input: Box<dyn std::ops::Deref<Target = [u8]>> = match open {
        "read" => Box::new(std::fs::read(path)?),
        // SAFETY: the usage above asks for an unchanging model file.
        "map" => Box::new(unsafe { MappedSource::open(path) }?),
        _ => return Err("Expected read or map".into()),
    };
    phases::sample("open");
    let mut sink = products::Products::default();
    let result = phases::measure(|| process(&input, &request, &mut sink))?;
    phases::sample("collected");
    assert!(result.instances.is_empty());
    assert_eq!(
        result.meshes.len(),
        if request.retain_meshes {
            sink.meshes
        } else {
            0
        }
    );
    println!(
        "{}",
        json!({
            "inputBytes": input.len(), "mode": mode.to_str(), "open": open, "meshes": sink.meshes,
            "productIds": sink.len(), "triangles": sink.triangles, "batches": sink.batches,
            "arrayBytes": sink.array_bytes, "arrayCapacityBytes": sink.capacity_bytes,
            "largestBatchBytes": sink.largest_batch_bytes, "retainedMeshes": result.meshes.len(),
            "productDigest": sink.digest(), "csgFailures": result.stats.total_csg_failures,
        })
    );
    Ok(())
}
