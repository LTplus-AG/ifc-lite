// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `dm_peak` - the #9582 data-model extraction reproducer: ONE extraction per
//! process, so `/usr/bin/time` attributes the process's peak RSS to it and
//! nothing else.
//!
//! This measures `extract_data_model_with` ALONE. It is not an end-to-end
//! number: a server parse also runs geometry, symbolic extraction and two
//! Parquet serializations beside it, and its peak is the whole pipeline's.
//! For that, use `scripts/perf/dm-e2e-ab.mjs`, which drives the real
//! `POST /api/v1/parse/parquet` route on both sides of an A/B.
//!
//! ## Commands
//!
//! ```shell
//! # Build once, then one process per measurement.
//! cargo build --profile server-release -p ifc-lite-processing --example dm_peak
//!
//! # macOS: peak RSS in bytes on the "maximum resident set size" line.
//! /usr/bin/time -l ./target/server-release/examples/dm_peak \
//!     tests/models/ara3d/schependomlaan.ifc --entities rooted
//!
//! # Linux: peak RSS in KiB on the "Maximum resident set size" line.
//! /usr/bin/time -v ./target/server-release/examples/dm_peak \
//!     tests/models/ara3d/schependomlaan.ifc --entities rooted
//!
//! # The pre-#9582 path - full table, then narrowed - for the base side of a
//! # lever A/B. See "How the base side is measured" below.
//! /usr/bin/time -l ./target/server-release/examples/dm_peak \
//!     tests/models/ara3d/schependomlaan.ifc --entities rooted-postfilter
//!
//! # Machine-readable row (one JSON object on stdout; --entities both prints two).
//! ./target/server-release/examples/dm_peak model.ifc --entities both --json
//! ```
//!
//! `server-release` is the profile the server ships (release plus
//! `panic = "unwind"`), so the extraction measured here is the one a parse
//! runs. The workspace `release` profile aborts on panic and is otherwise
//! identical; `profiling` adds symbols. Do not measure a `dev` build.
//!
//! ## How the base side is measured, and why it is the same binary
//!
//! `--entities rooted-postfilter` runs the default extraction (what
//! `extract_data_model` returns, plus the scan count) and then
//! `DataModelEntities::apply`, which is EXACTLY what every caller did before
//! #9582: the full metadata table built, then narrowed. #9582 did not change
//! either of those two functions - `extract_data_model` delegates to
//! `extract_data_model_with` with the defaults, and `apply` is untouched - so
//! the base algorithm is still reachable, and `rooted` vs
//! `rooted-postfilter` in ONE binary is the lever, with codegen, allocator
//! and host held fixed.
//!
//! It is also the only way to measure it here: a base checkout has no
//! `extract_data_model_with`, so this file cannot be injected into one and
//! built (`build-at-ref.sh --inject` fails at `use`). The genuine
//! two-binary, base-vs-branch comparison is `scripts/perf/dm-e2e-ab.mjs`,
//! which builds the server from each side; this harness isolates the lever
//! inside one build.
//!
//! `rooted_tests.rs` asserts the two paths produce the same data model table
//! for table, on real models and on spatial edge-case fixtures, so the
//! `digest` below is expected to MATCH between `rooted` and
//! `rooted-postfilter`. A run where it does not is a correctness failure, not
//! a measurement.
//!
//! Interleave the variants, one `/usr/bin/time` process per run, alternating
//! which goes first, and take the MEDIAN peak across repetitions; a single
//! run is noise. Run on an otherwise idle machine: a `cargo test` running
//! beside an earlier sweep is what inflated this harness's own spread to 43%
//! once (AGENTS.md, "Guard against contaminated measurement").
//!
//! ## The digest
//!
//! `--json` and the human line both carry `digest`, a 64-bit FNV-1a over
//! EVERY table of the resulting [`DataModel`], in a fixed order, each row
//! encoded as its `serde_json` form (struct field order, so the encoding is
//! the declaration). A table's name is folded in before its rows, so moving a
//! row between two tables cannot cancel out, and `total_entities` and
//! `refused` are folded in too. `digest` is therefore an output-identity
//! check across builds, not a performance number: equal digests mean the two
//! binaries produced the same data model table for table.
//!
//! It runs while the model is still live, inside the process `/usr/bin/time`
//! is measuring, so it holds one reused row buffer and never serializes a
//! whole table or the spatial hierarchy into one allocation. Its own footprint
//! is the largest single row, which no model makes large.
//!
//! It is NOT a wire-format check. `serialize_data_model_to_parquet` names its
//! own columns, and `DataModel` is not `Serialize`; the digest reads more
//! fields than the Parquet encoding carries, so it is the stricter of the two.

use ifc_lite_core::hash::{fnv1a64_extend, FNV64_OFFSET};
use ifc_lite_processing::data_model::{
    extract_data_model_with, DataModel, DataModelEntities, DataModelExtraction, DataModelOptions,
};
use serde::Serialize;

/// Fold one named table into the running hash: the name first (so a row that
/// moves between tables changes the digest), then the row count, then each
/// row's `serde_json` encoding.
///
/// `scratch` is reused across rows and across tables, so the digest's largest
/// transient allocation is ONE row's encoding rather than one table's. That
/// matters because `/usr/bin/time` measures the whole process: the digest runs
/// while the `DataModel` is still live, so anything it allocates can raise the
/// high-water mark this harness exists to report, and the rooted variant -
/// whose extraction peak is the low one - is where that would bite hardest.
fn fold_rows<T: Serialize>(hash: u64, name: &str, rows: &[T], scratch: &mut Vec<u8>) -> u64 {
    let mut hash = fnv1a64_extend(hash, name.as_bytes());
    hash = fnv1a64_extend(hash, &(rows.len() as u64).to_le_bytes());
    for row in rows {
        scratch.clear();
        serde_json::to_writer(&mut *scratch, row).expect("data-model rows are Serialize");
        hash = fnv1a64_extend(hash, scratch);
    }
    hash
}

/// FNV-1a over every table of the data model. See the module header.
fn digest(dm: &DataModel, total_entities: usize) -> u64 {
    let mut scratch: Vec<u8> = Vec::new();
    let mut hash = FNV64_OFFSET;
    hash = fnv1a64_extend(hash, &(total_entities as u64).to_le_bytes());
    hash = fold_rows(hash, "entities", &dm.entities, &mut scratch);
    hash = fold_rows(hash, "property_sets", &dm.property_sets, &mut scratch);
    hash = fold_rows(hash, "quantity_sets", &dm.quantity_sets, &mut scratch);
    hash = fold_rows(hash, "relationships", &dm.relationships, &mut scratch);
    hash = fold_rows(hash, "classifications", &dm.classifications, &mut scratch);
    hash = fold_rows(hash, "materials", &dm.materials, &mut scratch);
    hash = fold_rows(hash, "documents", &dm.documents, &mut scratch);
    // The spatial hierarchy is one struct, not a table, but it is folded field
    // by field rather than serialized whole: a whole-structure buffer is the
    // one allocation here that scales with the model, and it would land inside
    // the measured peak. Every field is a Vec, so no map iteration order can
    // reach the digest either way.
    let spatial = &dm.spatial_hierarchy;
    hash = fnv1a64_extend(hash, b"spatial_hierarchy");
    hash = fnv1a64_extend(hash, &(spatial.project_id as u64).to_le_bytes());
    hash = fold_rows(hash, "spatial_nodes", &spatial.nodes, &mut scratch);
    hash = fold_rows(hash, "element_to_storey", &spatial.element_to_storey, &mut scratch);
    hash = fold_rows(hash, "element_to_building", &spatial.element_to_building, &mut scratch);
    hash = fold_rows(hash, "element_to_site", &spatial.element_to_site, &mut scratch);
    hash = fold_rows(hash, "element_to_space", &spatial.element_to_space, &mut scratch);
    hash = fnv1a64_extend(hash, b"refused");
    hash = fnv1a64_extend(hash, dm.refused.as_deref().unwrap_or("").as_bytes());
    hash
}

/// What one extraction reports. Printed as one JSON object per variant under
/// `--json`, so a harness can diff two builds field by field.
fn report(
    path: &str,
    bytes: usize,
    variant: &str,
    dm: &DataModel,
    total_entities: usize,
    elapsed_ms: f64,
    json: bool,
) {
    let d = digest(dm, total_entities);
    if json {
        println!(
            "{}",
            serde_json::json!({
                "path": path,
                "file_bytes": bytes,
                "entities": variant,
                "rows": dm.entities.len(),
                "total_entities": total_entities,
                "property_sets": dm.property_sets.len(),
                "quantity_sets": dm.quantity_sets.len(),
                "relationships": dm.relationships.len(),
                "classifications": dm.classifications.len(),
                "materials": dm.materials.len(),
                "documents": dm.documents.len(),
                "spatial_nodes": dm.spatial_hierarchy.nodes.len(),
                "refused": dm.refused,
                "extract_ms": elapsed_ms,
                "digest": format!("{d:016x}"),
            })
        );
    } else {
        println!(
            "{path}  {:.1} MB  entities={variant}  rows={} / {} instances  \
             psets={} qsets={} rels={} spatial={}  {elapsed_ms:.0} ms  digest={d:016x}",
            bytes as f64 / 1e6,
            dm.entities.len(),
            total_entities,
            dm.property_sets.len(),
            dm.quantity_sets.len(),
            dm.relationships.len(),
            dm.spatial_hierarchy.nodes.len(),
        );
    }
}

const USAGE: &str =
    "usage: dm_peak <model.ifc> [--entities all|rooted|rooted-postfilter|both] [--json]";

/// A parsed command line.
#[derive(Debug, PartialEq)]
struct Cli {
    path: String,
    variants: Vec<&'static str>,
    json: bool,
}

/// What the arguments asked for: a run, or the usage text.
#[derive(Debug, PartialEq)]
enum Parsed {
    Run(Cli),
    Help,
}

fn entity_variants(value: &str) -> Option<Vec<&'static str>> {
    Some(match value {
        "all" => vec!["all"],
        "rooted" => vec!["rooted"],
        "rooted-postfilter" => vec!["rooted-postfilter"],
        // `both` is for a quick look, NOT for a peak measurement:
        // two extractions in one process share a high-water mark,
        // so `/usr/bin/time` can no longer attribute it.
        "both" => vec!["all", "rooted"],
        _ => return None,
    })
}

/// Parse the arguments after the program name. `Err` is the message to print
/// before exiting 2. One model per process is the point of this tool, so a
/// second path is refused instead of silently replacing the first.
fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Parsed, String> {
    let mut path: Option<String> = None;
    let mut variants = vec!["all"];
    let mut json = false;
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--entities" => {
                let value = args
                    .next()
                    .ok_or("dm_peak: --entities needs all|rooted|rooted-postfilter|both")?;
                variants = entity_variants(&value)
                    .ok_or_else(|| format!("dm_peak: unknown --entities {value:?}"))?;
            }
            "--json" => json = true,
            "-h" | "--help" => return Ok(Parsed::Help),
            other if other.starts_with('-') => return Err(format!("dm_peak: unknown flag {other:?}")),
            other => {
                if let Some(first) = &path {
                    return Err(format!("dm_peak: pass one model path, got {first:?} and {other:?}"));
                }
                path = Some(other.to_string());
            }
        }
    }
    let path = path.ok_or("dm_peak: pass one model path")?;
    Ok(Parsed::Run(Cli { path, variants, json }))
}

fn main() {
    let Cli { path, variants, json } = match parse_args(std::env::args().skip(1)) {
        Ok(Parsed::Run(cli)) => cli,
        Ok(Parsed::Help) => {
            println!("{USAGE}");
            return;
        }
        Err(message) => {
            eprintln!("{message}\n{USAGE}");
            std::process::exit(2);
        }
    };
    let content = match std::fs::read(&path) {
        Ok(content) => content,
        Err(e) => {
            eprintln!("dm_peak: cannot read {path}: {e} (fetch fixtures with `pnpm fixtures`)");
            std::process::exit(1);
        }
    };
    let bytes = content.len();

    for variant in variants {
        let started = std::time::Instant::now();
        let DataModelExtraction { model: dm, total_entities, .. } = match variant {
            // The pre-#9582 path: build every row, then drop five in six.
            // `extract_data_model` is exactly the default extraction's
            // `.model`; this keeps the scan count beside it.
            "rooted-postfilter" => {
                let mut extraction = extract_data_model_with(&content, DataModelOptions::default());
                DataModelEntities::Rooted.apply(&mut extraction.model);
                extraction
            }
            "rooted" => extract_data_model_with(
                &content,
                DataModelOptions::for_entities(DataModelEntities::Rooted),
            ),
            _ => extract_data_model_with(
                &content,
                DataModelOptions::for_entities(DataModelEntities::All),
            ),
        };
        let elapsed_ms = started.elapsed().as_secs_f64() * 1e3;
        report(&path, bytes, variant, &dm, total_entities, elapsed_ms, json);
        // Dropping here rather than at the end of main keeps a `--entities
        // both` run from holding two models at once; the peak is still
        // unattributable in that mode, but it is not doubled on purpose.
        drop(dm);
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_args, Cli, Parsed};

    fn parse(args: &[&str]) -> Result<Parsed, String> {
        parse_args(args.iter().map(|arg| arg.to_string()))
    }

    #[test]
    fn a_second_model_path_is_refused_not_substituted() {
        let error = parse(&["a.ifc", "b.ifc"]).unwrap_err();
        assert!(error.contains("\"a.ifc\"") && error.contains("\"b.ifc\""), "{error}");
        assert!(parse(&["a.ifc", "--json", "b.ifc"]).is_err());
    }

    #[test]
    fn the_missing_entities_value_names_every_accepted_variant() {
        let error = parse(&["a.ifc", "--entities"]).unwrap_err();
        for variant in ["all", "rooted", "rooted-postfilter", "both"] {
            assert!(error.contains(variant), "{error} omits {variant}");
        }
    }

    #[test]
    fn one_path_with_flags_parses_to_a_run() {
        assert_eq!(
            parse(&["--entities", "rooted-postfilter", "m.ifc", "--json"]),
            Ok(Parsed::Run(Cli { path: "m.ifc".into(), variants: vec!["rooted-postfilter"], json: true }))
        );
        assert_eq!(
            parse(&["m.ifc", "--entities", "both"]),
            Ok(Parsed::Run(Cli { path: "m.ifc".into(), variants: vec!["all", "rooted"], json: false }))
        );
        assert_eq!(parse(&["m.ifc", "-h"]), Ok(Parsed::Help));
        assert!(parse(&["m.ifc", "--entities", "some"]).is_err());
        assert!(parse(&[]).is_err());
    }
}
