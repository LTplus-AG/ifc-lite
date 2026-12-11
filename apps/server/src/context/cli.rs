// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::index::{Bounds, Limits, Manifest, SourceIndex};
use super::preparation::{job_key, PreparationResult, PreparationStore};
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

#[derive(Serialize)]
pub struct PilotReport {
    pub release: String,
    pub source_scope: String,
    pub license: String,
    pub attribution: String,
    pub source_shards: Vec<super::index::ShardInput>,
    pub index_digest: String,
    pub admission_bytes: usize,
    pub selected_row_groups: usize,
    pub declared_selected_decode_bytes: usize,
    pub scanned_rows: usize,
    pub matched_rows: usize,
    pub retained_array_bytes: usize,
    pub admission_millis: u128,
    pub query_read_millis: u128,
    pub artifact_directory: Option<String>,
    pub cache_hit: bool,
    pub result: PreparationResult,
}

#[cfg(test)]
pub fn pilot(manifest_path: &Path, bounds: Bounds) -> Result<PilotReport, String> {
    prepare(manifest_path, bounds, &manifest_path.parent().unwrap_or(Path::new(".")).join("context-artifacts"))
}
pub fn prepare(manifest_path: &Path, bounds: Bounds, cache: &Path) -> Result<PilotReport, String> {
    prepare_with_cancel(manifest_path, bounds, cache, &AtomicBool::new(false))
}

pub(super) fn prepare_with_cancel(manifest_path: &Path, bounds: Bounds, cache: &Path, cancel: &AtomicBool) -> Result<PilotReport, String> {
    super::index::cancelled(cancel)?;
    let file = std::fs::File::open(manifest_path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > 1024 * 1024 {
        return Err("manifest must be a regular file of at most 1 MiB".into());
    }
    use std::io::Read;
    let mut input = Vec::new();
    file.take(1024 * 1024 + 1)
        .read_to_end(&mut input)
        .map_err(|e| e.to_string())?;
    if input.len() > 1024 * 1024 {
        return Err("manifest byte cap exceeded".into());
    }
    let manifest: Manifest = serde_json::from_slice(&input).map_err(|e| e.to_string())?;
    let limits = Limits::default();
    let start = Instant::now();
    let index = SourceIndex::admit(
        manifest_path.parent().unwrap_or(Path::new(".")),
        manifest,
        limits,
        cancel,
    )?;
    let admission_millis = start.elapsed().as_millis();
    let start = Instant::now();
    let plan = index.query(bounds, limits)?;
    let key = job_key(
        &plan,
        &serde_json::json!({
            "purpose":"footprint-intermediate-v2", "horizontal_crs":"OGC:CRS84", "height_reference":"unknown",
            "massing":"disabled", "geometry_backend":"city-model-v1", "wkb_decoder":"strict-xy-v1", "ground":"unmeasured-visualization-plane-zero"
        }),
    )?;
    let store = PreparationStore::new(1, 1, 16 * 1024 * 1024);
    let read = index.read_plan(&plan, limits, cancel)?;
    let cached = super::durable::load(cache, &key)?;
    let cache_hit = cached.is_some();
    let artifact_directory = if read.matched_rows > 0 { Some(cache.join(&key).display().to_string()) } else { None };
    let state = store.run(key.clone(), cancel, || {
        if read.matched_rows == 0 {
            return Ok(PreparationResult::NoSource { reason: "no intersecting features in this finite admitted source scope".into() });
        }
        let catalog = match cached {
            Some(catalog) => catalog,
            None => {
                let mut model = super::footprints::prepare_footprints(&read.batches, cancel)?;
                model.metadata["release"] = serde_json::json!(index.manifest.release);
                model.metadata["license"] = serde_json::json!(index.manifest.license);
                model.metadata["attribution"] = serde_json::json!(index.manifest.attribution);
                model.metadata["index_digest"] = serde_json::json!(index.digest);
                model.metadata["source_scope"] = serde_json::json!(index.manifest.source_scope);
                model.metadata["source_shards"] = serde_json::json!(index.manifest.shards);
                model.metadata["query_bounds"] = serde_json::json!(bounds);
                model.metadata["rights_classification"] = serde_json::json!("local intermediate only; external serving/export requires artifact-specific ODbL review");
                let bytes = super::durable::encode_bounded(&model, super::durable::ARTIFACT_CAP)?;
                super::durable::publish(cache, &key, bytes, cancel)?
            }
        };
        Ok(PreparationResult::Prepared { catalog: std::sync::Arc::new(catalog) })
    })?;
    Ok(PilotReport {
        release: index.manifest.release.clone(),
        source_scope: index.manifest.source_scope.clone(),
        license: index.manifest.license.clone(),
        attribution: index.manifest.attribution.clone(),
        source_shards: index.shards.iter().map(|s| s.input.clone()).collect(),
        index_digest: index.digest.clone(),
        admission_bytes: index.admission_bytes,
        selected_row_groups: plan.selections.iter().map(|s| s.groups.len()).sum(),
        declared_selected_decode_bytes: plan.declared_decode_bytes,
        scanned_rows: read.scanned_rows,
        matched_rows: read.matched_rows,
        retained_array_bytes: read.retained_array_bytes,
        admission_millis,
        query_read_millis: start.elapsed().as_millis(),
        artifact_directory,
        cache_hit,
        result: state.as_ref().clone(),
    })
}

/// Returns true when the finite local-pilot command consumed the invocation.
pub fn run_local_pilot(args: &[String]) -> anyhow::Result<bool> {
    if args.first().map(String::as_str) != Some("--context-pilot") {
        return Ok(false);
    }
    if args.len() == 2 && args[1] == "--help" {
        println!("--context-pilot <local-manifest.json> <west,south,east,north>\nFinite local GeoParquet footprint preparation; optional fourth argument is artifact cache directory. Source XY degrees, unmeasured visualization Z=0; no trusted terrain placement. west>east crosses the dateline.");
        return Ok(true);
    }
    if !(3..=4).contains(&args.len()) {
        anyhow::bail!("usage: --context-pilot <local-manifest.json> <west,south,east,north> [artifact-directory]");
    }
    let numbers = args[2]
        .split(',')
        .map(str::parse::<f64>)
        .collect::<Result<Vec<_>, _>>()?;
    let [west, south, east, north]: [f64; 4] = numbers
        .try_into()
        .map_err(|_| anyhow::anyhow!("bounds require four numbers"))?;
    let bounds = Bounds {
        west,
        south,
        east,
        north,
    };
    if !bounds.valid() {
        anyhow::bail!("invalid geographic query bounds");
    }
    let default_cache = Path::new(&args[1]).parent().unwrap_or(Path::new(".")).join("context-artifacts");
    let cache = args.get(3).map(Path::new).unwrap_or(&default_cache); // not-an-attribute: command-line argument
    match prepare(Path::new(&args[1]), bounds, cache) {
        Ok(report) => println!("{}", serde_json::to_string(&report)?),
        Err(reason) => {
            println!(
                "{}",
                serde_json::to_string(&PreparationResult::Failed {
                    reason: reason.clone()
                })?
            );
            anyhow::bail!("context pilot failed: {reason}");
        }
    }
    Ok(true)
}
