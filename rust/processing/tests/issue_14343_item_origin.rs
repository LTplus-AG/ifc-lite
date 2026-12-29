// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Source cleanup keeps an authored surface's sub-grid corners, and drops the
//! sub-grid remnants of a boolean item, wherever the item sits: alone, beside
//! the other kind in one body, or behind a mapping.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_processing::process_geometry;
use std::collections::HashMap;

const BEAM: &str = include_str!("fixtures/socketed-beam.ifc");
const BOX: &str = include_str!("fixtures/sliver-corner-box.ifc");

/// Directed edges used twice once points merge at 10 µm, as the model-wide
/// beam winding test counts them.
fn repeated_edges(positions: &[f32], origin: [f64; 3], indices: &[u32]) -> usize {
    let mut uses: HashMap<_, u32> = HashMap::new();
    for t in indices.chunks_exact(3) {
        let key = |i: u32| {
            [0, 1, 2].map(|k| ((f64::from(positions[3 * i as usize + k]) + origin[k]) * 1e5).round() as i64)
        };
        for e in 0..3 {
            *uses.entry((key(t[e]), key(t[(e + 1) % 3]))).or_default() += 1;
        }
    }
    uses.values().filter(|&&n| n > 1).count()
}

/// Triangles lower than the 1/65536 m grid.
fn thin(mesh: &Mesh) -> usize {
    let at = |i: u32| nalgebra::Vector3::from_column_slice(&mesh.positions[3 * i as usize..][..3]).cast::<f64>();
    let thin = |t: &&[u32]| {
        let [a, b, c] = [t[0], t[1], t[2]].map(at);
        let longest = (b - a).norm().max((c - b).norm()).max((a - c).norm());
        (b - a).cross(&(c - a)).norm() / longest < 1. / 65536.
    };
    mesh.indices.chunks_exact(3).filter(thin).count()
}

#[test]
fn boolean_item_keeps_no_remnant_that_repeats_an_edge() {
    let result = process_geometry(BEAM);
    assert_eq!(result.meshes.len(), 1);
    let mesh = &result.meshes[0];
    assert!(mesh.indices.len() > 300 * 3, "both sockets are cut");
    assert_eq!(repeated_edges(&mesh.positions, mesh.origin, &mesh.indices), 0);
}

/// The beam and the box in one file: one product per arrangement, `ITEMS`.
fn model() -> String {
    let mut data: String = BEAM.split("ENDSEC;\nEND-ISO").next().unwrap().into();
    let first = BOX.find("#101=").unwrap();
    // Short enough that no corner triangle is an extreme needle.
    data.push_str(&BOX[first..BOX.rfind("ENDSEC;").unwrap()].replace("3800.0000", "300.0000").replace("0.0007", "0.0040"));
    data.push_str("#300=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,$,$);\n");
    for (id, items) in [(310, "#129"), (320, "#38"), (330, "#38,#129"), (340, "#332")] {
        data.push_str(&format!(
            "#{}=IFCSHAPEREPRESENTATION(#5,'Body','CSG',({items}));\n#{id}=IFCREPRESENTATIONMAP(#4,#{});\n\
             #{}=IFCMAPPEDITEM(#{id},#300);\n",
            id + 1, id + 1, id + 2
        ));
    }
    for (i, (items, _)) in ITEMS.iter().enumerate() {
        let id = 500 + 10 * i;
        data.push_str(&format!(
            "#{}=IFCSHAPEREPRESENTATION(#5,'Body','CSG',({items}));\n#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\n\
             #{id}=IFCBUILDINGELEMENTPROXY('3vB2YO$MX4xv5uCqZZ{i:03}',$,'P',$,$,#9,#{},$,$);\n",
            id + 1, id + 2, id + 1, id + 2
        ));
    }
    data + "ENDSEC;\nEND-ISO-10303-21;\n"
}

/// Which items' cleaned meshes an arrangement must equal, merged.
/// Direct boolean items get `#14444` straight-point folding before cleanup;
/// mapped boolean items do not, so the two have distinct references.
#[derive(Clone, Copy, PartialEq)]
enum Part { Beam, MappedBeam, Box, GridBox }
use Part::{Beam, Box as Corner, GridBox, MappedBeam};

const ITEMS: [(&str, &[Part]); 8] = [
    ("#38", &[Beam]),
    ("#129", &[Corner]),
    ("#322", &[MappedBeam]),
    ("#38,#129", &[Beam, Corner]),
    ("#129,#38", &[Corner, Beam]),
    // The second product to use a source takes it from the mapped cache.
    ("#312,#322", &[Corner, MappedBeam]),
    ("#322,#312", &[MappedBeam, Corner]),
    // One mapped item is one mark: a source that holds a boolean item keeps
    // the grid-based cleanup for all of it, nested sources included.
    ("#332,#342", &[MappedBeam, GridBox, MappedBeam, GridBox]),
];

#[test]
fn mapped_and_mixed_bodies_clean_each_item_by_its_own_origin() {
    let source = model();
    let index = build_entity_index(&source);
    let mut decoder = EntityDecoder::with_index(&source, index);
    let shared = GeometryRouter::new_mapped_item_cache();
    let mut merged = |i: usize| {
        let mut router = GeometryRouter::with_scale(0.001);
        router.enable_shared_mapped_item_cache(shared.clone());
        let element = decoder.decode_by_id(500 + 10 * i as u32).unwrap();
        router.process_element(&element, &mut decoder).unwrap()
    };
    let meshes: Vec<Mesh> = (0..ITEMS.len()).map(&mut merged).collect();
    let (beam, corner, mapped_beam) = (&meshes[0], &meshes[1], &meshes[2]);
    assert_eq!((corner.triangle_count(), thin(beam), thin(mapped_beam)), (14, 0, 0));
    assert!(thin(corner) > 0, "the box's short edge is below the grid");
    for ((items, parts), mesh) in ITEMS.iter().zip(&meshes) {
        let expected = parts.iter().fold((0, 0), |(triangles, slim), part| match part {
            Beam => (triangles + beam.triangle_count(), slim),
            MappedBeam => (triangles + mapped_beam.triangle_count(), slim),
            Corner => (triangles + 14, slim + thin(corner)),
            GridBox => (triangles + 12, slim),
        });
        assert_eq!((mesh.triangle_count(), thin(mesh)), expected, "items {items}");
    }

    // Per item, a mixed source marks each of its items. The pipeline welds
    // further, so the references are its own products of a single item.
    let styled = process_geometry(&source);
    let alone = |product, item| {
        let mut own = styled.meshes.iter().filter(|m| m.express_id == product && m.geometry_item_id == Some(item));
        own.next().map(|m| m.indices.len() / 3).expect("the item's own product")
    };
    let (direct_beam, mapped_beam_tris, corner_tris) = (alone(500, 38), alone(520, 38), alone(510, 129));
    assert_eq!(corner_tris, 14);
    // The beam file's own product, #15, is placed elsewhere and not compared.
    let own: Vec<_> = styled.meshes.iter().filter(|mesh| mesh.express_id >= 500).collect();
    assert_eq!(own.len(), 15, "one mesh per reached item");
    for mesh in own {
        let item = mesh.geometry_item_id.expect("per-item meshes");
        let idx = ((mesh.express_id - 500) / 10) as usize;
        let expected = match item {
            129 => corner_tris,
            38 if ITEMS[idx].1.contains(&Beam) => direct_beam,
            38 => mapped_beam_tris,
            other => panic!("unexpected item #{other} on #{}", mesh.express_id),
        };
        assert_eq!(mesh.indices.len() / 3, expected, "#{} #{item}", mesh.express_id);
    }
}
