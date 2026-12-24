// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: the browser batches mesh every element in the units of its own
//! project, on the instance that ran the pre-pass and on a worker told by it.
//! The native tests ask the same of the same file.

#[path = "../../../../processing/tests/common/mixed_units_14634.rs"]
pub(crate) mod mixed_units;

use super::batch_output::ElementMeshOutput;
use super::batch_wire::BatchWire;
use super::prepass_once::PrepassOnceData;
use super::project_units::{BatchUnits, ProjectUnitColumns};
use crate::api::IfcAPI;
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::GeometryRouter;
use mixed_units::{assert_true_sizes, collect, id, model, Units, BEAM, METRE, METRE_DEGREE, MILLIMETRE_DEGREE, WALL};
use std::collections::{BTreeMap, BTreeSet};

const PAIRS: [[Units; 2]; 4] = [
    [METRE, MILLIMETRE_DEGREE],
    [MILLIMETRE_DEGREE, METRE],
    [METRE, METRE_DEGREE],
    [METRE_DEGREE, METRE],
];

/// Mesh the jobs of `pre` on `api`, `per_batch` at a time.
fn batches(api: &IfcAPI, content: &[u8], pre: &PrepassOnceData, per_batch: usize) -> Vec<ElementMeshOutput> {
    let mut jobs = vec![0; pre.total_jobs() * 3];
    pre.write_jobs(|at, value| jobs[at as usize] = value);
    let mut outputs = Vec::new();
    for chunk in jobs.chunks(per_batch * 3) {
        let wire = BatchWire {
            jobs_flat: chunk,
            unit_scale: pre.meta.length_unit_scale,
            rtc_x: 0.0,
            rtc_y: 0.0,
            rtc_z: 0.0,
            needs_shift: false,
            void_keys: &pre.void_keys,
            void_counts: &pre.void_counts,
            void_values: &pre.void_values,
            style_ids: &pre.style_ids,
            style_colors: &pre.style_colors,
            plane_angle_to_radians: Some(pre.meta.plane_angle_to_radians),
            material_element_ids: None,
            material_color_counts: None,
            material_colors_rgba: None,
        };
        let (output, _, placeholders) = api.produce_batch(content, &wire, true);
        assert!(placeholders.is_empty(), "a placeholder stands for another element's size");
        outputs.extend(output);
    }
    outputs
}

fn assert_drawn(outputs: &[ElementMeshOutput], units: [Units; 2]) {
    let mut drawn = BTreeMap::new();
    for mesh in outputs.iter().flat_map(|output| &output.meshes) {
        collect(&mut drawn, mesh.express_id, &mesh.positions, &mesh.indices, mesh.origin);
    }
    assert_true_sizes(&drawn, units);
}

fn install(api: &IfcAPI, pre: &PrepassOnceData) {
    let columns = ProjectUnitColumns::new(pre.project_units.as_ref().expect("premise: the units differ"));
    api.install_project_units(columns).expect("columns of one map fit together");
}

#[test]
fn every_element_is_meshed_in_the_units_of_its_project() {
    for units in PAIRS {
        let file = model(units);
        let content = file.as_bytes();
        let api = IfcAPI::new();
        let pre = api.build_prepass_once_data(content);
        // All at once, and one at a time: the units do not leak into the next job.
        assert_drawn(&batches(&api, content, &pre, usize::MAX / 3), units);
        assert_drawn(&batches(&api, content, &pre, 1), units);

        let worker = IfcAPI::new();
        install(&worker, &pre);
        assert_drawn(&batches(&worker, content, &pre, 4), units);
    }
}

#[test]
fn a_shape_drawn_in_two_units_has_two_identities() {
    let file = model([METRE, MILLIMETRE_DEGREE]);
    let api = IfcAPI::new();
    let pre = api.build_prepass_once_data(file.as_bytes());
    let outputs = batches(&api, file.as_bytes(), &pre, usize::MAX / 3);
    let [first, second] = [0, 1].map(|project| {
        let beam = outputs.iter().filter(|output| output.id == id(project, BEAM));
        let shapes = beam.flat_map(|output| &output.meshes).filter_map(|mesh| mesh.instance.as_ref());
        shapes.map(|shape| shape.rep_identity).collect::<BTreeSet<u128>>()
    });
    assert!(first.is_disjoint(&second), "{first:?} and {second:?}");
}

/// A file may hold thousands of projects: a batch pays for those it draws.
#[test]
fn a_batch_prepares_only_the_units_its_elements_have() {
    let api = IfcAPI::new();
    let columns = ProjectUnitColumns {
        ids: vec![1, 2, 3],
        groups: vec![2, 1, 0],
        unit_scales: vec![0.1, 0.01, 0.001],
        plane_angles: vec![1.0; 3],
    };
    api.install_project_units(columns).expect("the columns fit together");
    let mut prepared = Vec::new();
    // Element 9 is the first project's.
    let jobs = [3, 0, 0, 9, 0, 0, 1, 0, 0, 3, 0, 0];
    let units = BatchUnits::new(api.project_units().expect("installed above"), &jobs, |group| {
        prepared.push(group.unit_scale);
        (EntityDecoder::new(""), GeometryRouter::new())
    });
    assert_eq!(units.lanes.len(), 2);
    assert_eq!(prepared, [0.1, 0.001]);
}

/// The walls' records are equal but for their numbers' unit, so a plan that
/// compares records must not run, even when the host armed one.
#[test]
fn an_armed_global_plan_does_not_govern_a_mixed_file() {
    let file = model([METRE, METRE_DEGREE]);
    let api = IfcAPI::new();
    assert!(api.build_prepass_once_data(file.as_bytes()).project_units.is_some(), "premise: the units differ");
    api.set_global_instance_plan(&[50], &[100]);
    api.add_global_key_plan(&[id(0, WALL), id(1, WALL)], &[0, 0]);
    assert!(api.global_plan().is_some(), "premise: the plan is armed");
    assert!(api.governing_global_plan(true, false).is_none());

    let same = model([METRE, METRE]);
    let api = IfcAPI::new();
    assert!(api.build_prepass_once_data(same.as_bytes()).project_units.is_none());
    api.set_global_instance_plan(&[50], &[100]);
    assert!(api.governing_global_plan(true, false).is_some(), "equal units keep it");
}

#[test]
fn the_table_goes_with_its_file_and_a_broken_one_is_refused() {
    let file = model([METRE, MILLIMETRE_DEGREE]);
    let api = IfcAPI::new();
    let pre = api.build_prepass_once_data(file.as_bytes());
    assert!(api.project_units().is_some());
    api.set_entity_index(&[1], &[0], &[1]).expect("columns of one length");
    assert!(api.project_units().is_none(), "a new index is a new file");
    install(&api, &pre);
    api.clear_pre_pass_cache();
    assert!(api.project_units().is_none());

    let columns = |ids: &[u32], groups: &[u32]| ProjectUnitColumns {
        ids: ids.to_vec(),
        groups: groups.to_vec(),
        unit_scales: vec![0.001],
        plane_angles: vec![1.0],
    };
    assert!(api.install_project_units(columns(&[1, 2], &[0])).is_err());
    assert!(api.install_project_units(columns(&[1], &[1])).is_err(), "a group without units");
    assert!(api.project_units().is_none());
}
