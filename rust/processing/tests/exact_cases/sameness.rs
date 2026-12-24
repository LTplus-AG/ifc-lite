// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The same file gives the same bits, on any number of threads and every
//! time. Any other group's cases can be put through [`assert_same`].

use crate::openings::{catalogue, wall_with_window};
use crate::support::{on_threads, Case, StepModel, NEAR};
use crate::{copies, explicit, limits, swept};
use ifc_lite_processing::{result_fingerprint, ProcessingResult};

/// One, a few, and one per core.
const THREADS: [usize; 3] = [1, 4, 0];
const REPEATS: usize = 3;

/// Every bit of the result but how it was reached: each worker has its own
/// point cache, and the diagnostics count what each worker met.
fn bits(mut result: ProcessingResult) -> String {
    result.stats.point_cache_hits = 0;
    result.stats.point_cache_misses = 0;
    result.stats.geometry_diagnostics = None;
    result_fingerprint(&result, false)
}

/// Fails unless `text` gives bit-identical results on 1, 4 and all threads,
/// three times each.
pub fn assert_same(name: &str, text: &[u8]) {
    let mut first: Option<String> = None;
    for threads in THREADS {
        for repeat in 1..=REPEATS {
            let result = on_threads(threads, text);
            assert!(!result.meshes.is_empty(), "{name}: nothing to compare");
            let bits = bits(result);
            let first = first.get_or_insert_with(|| bits.clone());
            assert_eq!(
                &bits, first,
                "{name}: run {repeat} on {threads} threads differs from the first on 1"
            );
        }
    }
}

/// All `cases` in one file, `copies` of each, 20 m apart. One file with one
/// product is one job; only many of them can meet in a different order.
pub fn together(cases: &[Case], copies: usize) -> String {
    let mut model = StepModel::metres();
    for copy in 0..copies {
        for (i, case) in cases.iter().enumerate() {
            let at = [20.0 * i as f64, 20.0 * copy as f64, 0.0];
            let frame = model.axis(at, NEAR.z, NEAR.x);
            let placement = model.placement(None, frame);
            case.write(&mut model, placement);
        }
    }
    model.finish()
}

fn small_openings() -> Vec<Case> {
    catalogue()
        .into_iter()
        .filter(|case| !case.name.starts_with("1000 "))
        .collect()
}

/// Three copies, because identical hosts share a cut from three on.
#[test]
fn all_openings_in_one_file() {
    assert_same("all openings", together(&small_openings(), 3).as_bytes());
}

/// Every copy, every swept and explicit shape, and those near a tolerance.
#[test]
fn all_other_shapes_in_one_file() {
    let mut cases = copies::cases();
    cases.extend(swept::catalogue());
    cases.extend(explicit::catalogue());
    cases.extend(limits::cases());
    assert_same("all other shapes", together(&cases, 3).as_bytes());
}

#[test]
fn a_file_scanned_in_chunks() {
    let (model, _) = wall_with_window().model(&NEAR);
    let (text, _) = crate::index::padded(&model.records(), 0);
    assert_same("a file above 8 MiB", text.as_bytes());
}

/// Two products with one id, far apart in the file. The standard forbids it
/// and this project has no rule for it, so nothing is said here about which
/// one is drawn; see what is printed. It must only be the same every time,
/// however many chunks the file is scanned in: up to 4 for 9 MiB. That the
/// records are the same for every size of piece is tested in `index::borders`,
/// whose file has an id twice as well.
#[test]
fn two_products_with_one_id() {
    let (model, wall) = wall_with_window().model(&NEAR);
    let mut records = model.records();
    let first = records[wall as usize - 1].clone();
    let second = first.replace("=IFCWALL('0", "=IFCMEMBER('1");
    assert_ne!(first, second, "record #{wall} is not a wall");
    records.push(second);
    let small = ifc_lite_testkit::step_file("IFC4", &records);
    let (large, _) = crate::index::padded(&records, 0);
    for text in [small, large] {
        let mut first = None;
        for threads in [1, 2, 3, 4, 8] {
            let result = on_threads(threads, text.as_bytes());
            let drawn: Vec<_> = result
                .meshes
                .iter()
                .map(|m| (m.express_id, m.ifc_type.as_str(), m.indices.len() / 3))
                .collect();
            println!("{} bytes, {threads} threads: {drawn:?}", text.len());
            let bits = bits(result);
            let first = first.get_or_insert_with(|| bits.clone());
            assert_eq!(&bits, first, "{threads} threads differ from 1");
        }
    }
}
