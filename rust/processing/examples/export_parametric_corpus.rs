// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Export compact GPU parametric descriptors + exact CPU kernel reference
//! metrics for every solid in the four target classes across an IFC corpus.
//!
//! Outputs NDJSON (one JSON object per captured item, tagged with model name
//! and model extent) so the WebGPU compute harness can benchmark and run the
//! mandatory mesh-equivalence oracle on every single corpus element.

use ifc_lite_geometry::gpu_parametric::{self, CapturedGpuItem};
use ifc_lite_processing::{process, ProcessingRequest};
use serde_json::json;
use std::io::{BufWriter, Write};
use std::path::PathBuf;

fn main() {
    let _ = rayon::ThreadPoolBuilder::new().num_threads(1).build_global();
    let paths: Vec<PathBuf> = std::env::args().skip(1).map(PathBuf::from).collect();
    assert!(!paths.is_empty(), "usage: export_parametric_corpus <model.ifc>...");

    let stdout = std::io::stdout();
    let mut out = BufWriter::new(stdout.lock());
    let mut total_items = 0usize;

    for (idx, path) in paths.iter().enumerate() {
        let bytes = match std::fs::read(path) {
            Ok(b) => b,
            Err(e) => { eprintln!("read {}: {e}", path.display()); continue; }
        };
        gpu_parametric::clear_captured();
        let res = process(&bytes, &ProcessingRequest::full_pass(), &mut ());
        let items = gpu_parametric::take_captured();

        // Compute model extent in metres from all meshes for the relative 1e-6 bbox check.
        let mut mn = [f64::INFINITY; 3];
        let mut mx = [f64::NEG_INFINITY; 3];
        for m in &res.meshes {
            for p in m.positions.chunks_exact(3) {
                for k in 0..3 {
                    let v = p[k] as f64 + m.origin[k];
                    mn[k] = mn[k].min(v);
                    mx[k] = mx[k].max(v);
                }
            }
        }
        let model_size = if mn[0].is_finite() {
            ((mx[0] - mn[0]).powi(2) + (mx[1] - mn[1]).powi(2) + (mx[2] - mn[2]).powi(2))
                .sqrt()
                .max(1.0)
        } else {
            1.0
        };
        let model_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("unknown");
        let n_param = items.iter().filter(|i| matches!(i, CapturedGpuItem::ParametricExtrusion { .. })).count();
        let n_arb = items.iter().filter(|i| matches!(i, CapturedGpuItem::ArbitraryExtrusion { .. })).count();
        let n_sw = items.iter().filter(|i| matches!(i, CapturedGpuItem::SweptDisk { .. })).count();
        let n_rev = items.iter().filter(|i| matches!(i, CapturedGpuItem::Revolved { .. })).count();
        let n_surf = items.iter().filter(|i| matches!(i, CapturedGpuItem::SurfaceSweep { .. })).count();
        eprintln!(
            "[{}/{}] {model_name}: {} items (param={n_param}, arb={n_arb}, swept={n_sw}, rev={n_rev}, surf={n_surf}) | modelSize={model_size:.2}m",
            idx + 1, paths.len(), items.len()
        );
        total_items += items.len();
        for item in items {
            let line = json!({
                "model": model_name,
                "modelSize": model_size,
                "item": item,
            });
            writeln!(out, "{line}").expect("write jsonl");
        }
    }
    out.flush().expect("flush");
    eprintln!("TOTAL CAPTURED ITEMS: {total_items}");
}
