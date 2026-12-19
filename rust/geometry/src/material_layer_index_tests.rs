// SPDX-License-Identifier: MPL-2.0

use super::*;

fn sample_index() -> MaterialLayerIndex {
    let mut index = MaterialLayerIndex::new();
    // A three-layer sliceable wall (Axis2, POSITIVE, offset -0.15).
    index.element_to_buildup.insert(
        100,
        LayerBuildup::Sliceable {
            layers: vec![
                LayerInfo {
                    material_id: 200,
                    thickness: 0.05,
                },
                LayerInfo {
                    material_id: 201,
                    thickness: 0.2,
                },
                LayerInfo {
                    material_id: 200,
                    thickness: 0.05,
                },
            ],
            axis: LayerAxis::Axis2,
            direction_sense: 1.0,
            offset_from_reference_line: -0.15,
        },
    );
    // A two-layer slab along Axis3, NEGATIVE, with a zero-material air gap.
    index.element_to_buildup.insert(
        101,
        LayerBuildup::Sliceable {
            layers: vec![
                LayerInfo {
                    material_id: 0,
                    thickness: 0.1,
                },
                LayerInfo {
                    material_id: 300,
                    thickness: 0.25,
                },
            ],
            axis: LayerAxis::Axis3,
            direction_sense: -1.0,
            offset_from_reference_line: 0.0,
        },
    );
    // A NotSliceable association (single material / constituent set).
    index
        .element_to_buildup
        .insert(102, LayerBuildup::NotSliceable);
    index
}

#[test]
fn to_flat_from_flat_is_identity() {
    let index = sample_index();
    let flat = index.to_flat();
    let restored = MaterialLayerIndex::from_flat(
        &flat.element_ids,
        &flat.axis,
        &flat.layer_counts,
        &flat.direction_sense,
        &flat.offset,
        &flat.layer_material_ids,
        &flat.layer_thicknesses,
    )
    .expect("well-formed");
    assert_eq!(
        index, restored,
        "flat round-trip must reproduce the index bit-for-bit"
    );
}

#[test]
fn empty_index_round_trips_to_empty() {
    let index = MaterialLayerIndex::new();
    let flat = index.to_flat();
    assert!(flat.element_ids.is_empty());
    let restored = MaterialLayerIndex::from_flat(
        &flat.element_ids,
        &flat.axis,
        &flat.layer_counts,
        &flat.direction_sense,
        &flat.offset,
        &flat.layer_material_ids,
        &flat.layer_thicknesses,
    )
    .expect("well-formed");
    assert_eq!(index, restored);
    assert!(restored.is_empty());
}

#[test]
fn from_flat_bails_on_truncated_buffer() {
    // element_ids says one record but the per-record arrays are empty:
    // refused, not a panic, an OOB index or a partial index.
    let restored = MaterialLayerIndex::from_flat(&[100], &[], &[], &[], &[], &[], &[]);
    assert!(restored.is_none());
}
