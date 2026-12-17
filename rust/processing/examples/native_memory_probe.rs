// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Linux phase memory attribution for #13918. Start a fresh process per mode.
//! Usage: native_memory_probe model.ifc full|batched|stream
//! Emits JSON lines. VmHWM is the process high-water mark since launch. RSS
//! includes allocator retention. The array totals count positions, normals
//! and indices delivered across all batches, including those already dropped.
//! Hashing runs inside the sink, so use perf_probe for elapsed measurements.
//! `full` retains one chunk. `batched` and `stream` use the same 50-job
//! chunks, with only `batched` retaining the meshes in the final result.

#[path = "perf_probe/fingerprint.rs"]
mod fingerprint;
#[path = "native_memory_probe/products.rs"]
mod products;

use ifc_lite_processing::{process, ProcessingRequest};
use serde_json::json;
use std::error::Error;
use std::sync::{Arc, Mutex};
use tracing::span::Id;
use tracing::Subscriber;
use tracing_subscriber::layer::{Context, Layer, SubscriberExt};
use tracing_subscriber::registry::LookupSpan;

fn sample(phase: &str) {
    let status = std::fs::read_to_string("/proc/self/status").expect("requires Linux procfs");
    let kib = |key: &str| {
        status
            .lines()
            .find_map(|line| line.strip_prefix(key))
            .and_then(|s| s.split_whitespace().next()?.parse::<usize>().ok())
            .expect("missing Linux memory counter")
    };
    println!(
        "{}",
        json!({"phase":phase, "rssKiB":kib("VmRSS:"), "peakKiB":kib("VmHWM:")})
    );
}

#[derive(Clone, Default)]
struct Memory(Arc<Mutex<Vec<&'static str>>>);

impl<S: Subscriber + for<'a> LookupSpan<'a>> Layer<S> for Memory {
    fn on_exit(&self, id: &Id, ctx: Context<'_, S>) {
        let Some(span) = ctx.span(id) else { return };
        if matches!(span.name(), "scan_prepass" | "preprocess" | "geometry") {
            sample(span.name());
            self.0.lock().unwrap().push(span.name());
        }
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [path, mode] = args.as_slice() else {
        return Err("Usage: native_memory_probe model.ifc full|batched|stream".into());
    };
    let request = match mode.to_str() {
        Some("full") => ProcessingRequest::full_pass(),
        Some("batched") => ProcessingRequest::default().retain_meshes(true),
        Some("stream") => ProcessingRequest::default().retain_meshes(false),
        _ => return Err("Expected full, batched or stream".into()),
    };
    if !std::path::Path::new("/proc/self/status").is_file() {
        return Err("native_memory_probe requires Linux procfs".into());
    }
    sample("start");
    let input = std::fs::read(path)?;
    sample("read");
    let mut sink = products::Products::default();
    let memory = Memory::default();
    let subscriber = tracing_subscriber::registry().with(memory.clone().with_filter(
        tracing_subscriber::filter::filter_fn(|m| {
            m.is_span() && m.target() == "ifc_lite_processing::processor"
        }),
    ));
    let result =
        tracing::subscriber::with_default(subscriber, || process(&input, &request, &mut sink));
    sample("collected");
    if *memory.0.lock().unwrap() != ["scan_prepass", "preprocess", "geometry"] {
        return Err("Incomplete or unexpected processing phases".into());
    }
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
            "inputBytes": input.len(), "mode": mode.to_str(), "meshes": sink.meshes,
            "productIds": sink.len(), "triangles": sink.triangles, "batches": sink.batches,
            "arrayBytes": sink.array_bytes, "arrayCapacityBytes": sink.capacity_bytes,
            "largestBatchBytes": sink.largest_batch_bytes, "retainedMeshes": result.meshes.len(),
            "productDigest": sink.digest(), "csgFailures": result.stats.total_csg_failures,
        })
    );
    Ok(())
}
