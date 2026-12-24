// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#[path = "../tests/common/mixed_units_14634.rs"]
pub(crate) mod mixed_units;

use super::*;
use ifc_lite_core::build_entity_index;
use ifc_lite_geometry::InstanceMeta;
use mixed_units::{id, model, with_a_refused_unit, BEAM, METRE, MILLIMETRE_DEGREE, WALL};

/// The log names a later project whose elements are missing, and only then.
#[test]
fn the_log_says_that_a_later_project_is_refused() {
    let elements = [id(0, BEAM), id(1, BEAM), id(1, WALL)];
    let notes_of = |file: &str| {
        let content = file.as_bytes();
        let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
        let units = units_of_file(content, &mut decoder).expect("the units differ");
        notes(&units, &elements, &mut decoder).into_iter().filter(|note| note.contains("not drawn")).collect::<Vec<_>>()
    };
    assert_eq!(
        notes_of(&with_a_refused_unit()),
        ["A later project of this file has an unusable length unit (factor #2107), so 2 of its elements are not drawn."]
    );
    assert!(notes_of(&model([METRE, MILLIMETRE_DEGREE])).is_empty());
}

/// A map drawn on both sides (bit 32, #14582) in three unit groups: six shapes
/// of one `IfcRepresentationMap`, and a direct solid that keeps its hash.
#[test]
fn a_map_keeps_its_id_and_its_side_in_every_unit_group() {
    const MAP: u32 = u32::MAX;
    const MIRRORED: u128 = 1 << 32;
    const DIRECT: u128 = (1 << 127) | 42;
    let shapes = [u128::from(MAP), u128::from(MAP) | MIRRORED, DIRECT];
    let in_group = |group: Option<usize>| {
        let mut meshes = shapes.map(|rep_identity| {
            MeshData::new(1, "IfcWall".to_string(), Vec::new(), Vec::new(), Vec::new(), [1.0; 4])
                .with_instance(Some(InstanceMeta {
                    transform: [0.0; 16],
                    local_transform: None,
                    canonical_transform: None,
                    rep_identity,
                    instanceable: true,
                }))
        });
        if let Some(group) = group {
            separate_shapes(meshes.iter_mut(), group);
        }
        meshes.map(|mesh| mesh.instance.expect("set above").rep_identity)
    };
    let drawn = [None, Some(0), Some(1)].map(in_group);
    let mapped: std::collections::BTreeSet<u128> = drawn.iter().flat_map(|[plain, mirrored, _]| [*plain, *mirrored]).collect();
    assert_eq!(mapped.len(), 6, "{mapped:x?}");
    for [plain, mirrored, direct] in drawn {
        assert_eq!([plain as u32, mirrored as u32], [MAP, MAP]);
        assert_eq!(plain ^ mirrored, MIRRORED, "the sides stay each other's twin");
        assert_eq!(direct, DIRECT);
    }
}
