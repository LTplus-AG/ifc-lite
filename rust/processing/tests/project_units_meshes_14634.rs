// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: every element of a file with projects in different units is meshed in
//! the units of its own project. Before, all were read in the first project's,
//! so a millimetre project beside a metre one was drawn a thousand times too big.

#[path = "common/mixed_units_14634.rs"]
mod mixed_units;

use ifc_lite_processing::{process, Batching, Features, ProcessingRequest, ProcessingResult};
use mixed_units::{
    assert_true_sizes, collect, id, model, with_a_refused_unit, Units, BEAM, METRE, METRE_DEGREE, MILLIMETRE_DEGREE,
};
use std::collections::{BTreeMap, BTreeSet};

fn meshed(file: &str, instancing: bool) -> ProcessingResult {
    let request = ProcessingRequest::default()
        .batching(Batching::new(50, 50))
        .features(Features::default().properties(false).presentation_layers(false))
        .instancing(instancing);
    process(file.as_bytes(), &request, &mut ())
}

const PAIRS: [[Units; 2]; 4] = [
    [METRE, MILLIMETRE_DEGREE],
    [MILLIMETRE_DEGREE, METRE],
    [METRE, METRE_DEGREE],
    [METRE_DEGREE, METRE],
];

#[test]
fn every_element_is_meshed_in_the_units_of_its_project() {
    for units in PAIRS {
        // Asked for or not, a mixed file is drawn without placeholders.
        for instancing in [false, true] {
            let result = meshed(&model(units), instancing);
            assert!(result.instances.is_empty(), "{units:?}: a placeholder stands for another element's size");
            let mut drawn = BTreeMap::new();
            for mesh in &result.meshes {
                collect(&mut drawn, mesh.express_id, &mesh.positions, &mesh.indices, mesh.origin);
            }
            assert_true_sizes(&drawn, units);
        }
    }
}

/// Both beams draw one `IfcRepresentationMap`; at two sizes it is two shapes.
#[test]
fn a_shape_drawn_in_two_units_has_two_identities() {
    let identities = |units: [Units; 2]| -> [BTreeSet<u128>; 2] {
        let result = meshed(&model(units), false);
        [0, 1].map(|project| {
            let beam = result.meshes.iter().filter(|mesh| mesh.express_id == id(project, BEAM));
            beam.filter_map(|mesh| Some(mesh.instance.as_ref()?.rep_identity)).collect()
        })
    };
    let [first, second] = identities([METRE, MILLIMETRE_DEGREE]);
    assert!(first.is_disjoint(&second), "{first:?} and {second:?}");
    let [first, second] = identities([METRE, METRE]);
    assert_eq!(first, second, "equal units keep the one identity");
}

/// A unit whose name cannot be read is read as in a file of its own, not as the
/// first project's.
#[test]
fn a_misspelt_unit_name_keeps_the_size_of_its_own_project() {
    let units = [METRE, MILLIMETRE_DEGREE];
    let file = model(units).replace("#2102=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);", "#2102=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METER.);");
    assert!(file.contains(".METER."), "premise: the name is misspelt");
    let mut drawn = BTreeMap::new();
    for mesh in &meshed(&file, false).meshes {
        collect(&mut drawn, mesh.express_id, &mesh.positions, &mesh.indices, mesh.origin);
    }
    assert_true_sizes(&drawn, units);
}

/// A unit geometry has to refuse takes down its own project only.
#[test]
fn a_refused_unit_refuses_the_elements_of_its_project_alone() {
    let refused = with_a_refused_unit();
    let result = meshed(&refused, false);
    let drawn: BTreeSet<u32> = result.meshes.iter().map(|mesh| mesh.express_id).collect();
    assert!(drawn.contains(&id(0, BEAM)), "the first project is drawn: {drawn:?}");
    assert!(drawn.iter().all(|id| *id < 2000), "nothing of the second project is drawn: {drawn:?}");
    assert!(result.stats.refused_input_elements >= 5, "{}", result.stats.refused_input_elements);
    assert_eq!(result.stats.refused_prepass_records, 1);
}
