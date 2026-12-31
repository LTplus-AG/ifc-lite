// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15458. A length unit whose chain of units leads to no metre draws nothing,
//! where the outer factor alone used to be read as metres. The parser reads
//! the same files in `packages/parser/src/length-chain-15458.test.ts`.

use ifc_lite_core::EntityDecoder;
use ifc_lite_processing::process_geometry;
use ifc_lite_processing::stream_meta::{resolve_stream_meta, MetaMode, StreamMeta};
use std::collections::BTreeMap;

#[derive(serde::Deserialize)]
struct Cube {
    cube: Vec<String>,
}

#[derive(serde::Deserialize)]
struct Followed {
    unit: String,
    metres: f64,
}

#[derive(serde::Deserialize)]
struct Chains {
    followed: BTreeMap<String, Followed>,
    refused: BTreeMap<String, String>,
}

fn chains() -> Chains {
    let raw = include_str!("../../core/tests/fixtures/length_chain_15458.json");
    serde_json::from_str(raw).unwrap()
}

fn cube(unit: &str) -> String {
    let raw = include_str!("../../core/tests/fixtures/offset_length_15457.json");
    let file: Cube = serde_json::from_str(raw).unwrap();
    file.cube.join("\n").replace("{unit}", unit)
}

fn stream_meta(step: &str) -> StreamMeta {
    let mut decoder = EntityDecoder::new(step);
    resolve_stream_meta(MetaMode::SmallFileSingle, step.as_bytes(), Some(1), None, &mut decoder)
}

#[test]
fn a_chain_that_reaches_the_metre_or_a_known_name_is_drawn_to_size() {
    let chains = chains();
    assert!(!chains.followed.is_empty());
    for (name, Followed { unit, metres }) in chains.followed {
        let step = cube(&unit);
        let result = process_geometry(&step);
        assert_eq!(result.metadata.length_unit_refused, None, "{name}");
        assert_eq!(result.meshes.len(), 1, "{name}");
        for axis in 0..3 {
            let values = result.meshes[0].positions.iter().skip(axis).step_by(3).copied();
            let span = values.clone().fold(f32::NEG_INFINITY, f32::max)
                - values.fold(f32::INFINITY, f32::min);
            assert!((f64::from(span) / metres - 1.0).abs() < 1e-6, "{name} axis {axis}: {span}");
        }
        let meta = stream_meta(&step);
        assert_eq!(meta.length_unit_refused, None, "{name}");
        assert!((meta.length_unit_scale / metres - 1.0).abs() < 1e-12, "{name}");
    }
}

#[test]
fn a_chain_that_leads_to_no_metre_draws_nothing_and_reports_the_refusal() {
    let chains = chains();
    assert!(!chains.refused.is_empty());
    for (name, unit) in chains.refused {
        let step = cube(&unit);
        let result = process_geometry(&step);
        assert!(result.meshes.is_empty(), "{name}: drawn at an invented size");
        assert_eq!(result.stats.refused_input_elements, 1, "{name}");
        assert_eq!(result.metadata.length_unit_scale, None, "{name}");
        assert!(result.metadata.length_unit_refused.is_some(), "{name}");
        assert_eq!(
            stream_meta(&step).length_unit_refused,
            result.metadata.length_unit_refused,
            "{name}"
        );
    }
}
