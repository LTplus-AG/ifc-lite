// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{
    placement::{resolve_chain, resolve_chain_relative},
    Point3,
};
use proptest::prelude::*;
use std::fmt::Write;

type Placement = (i32, i32, i32, usize);
const ROTATIONS: [(i32, i32); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];

fn placement_file(links: &[Placement], planar: bool) -> String {
    let mut file = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n".to_string();
    for (i, &(x, y, z, quarter)) in links.iter().enumerate() {
        let id = 4 * i + 1;
        let parent = if i == 0 {
            "$".to_string()
        } else {
            format!("#{}", id - 4)
        };
        let (dx, dy) = ROTATIONS[quarter];
        let point = id + 1;
        let direction = id + 2;
        let axis = id + 3;
        writeln!(file, "#{id}=IFCLOCALPLACEMENT({parent},#{axis});").unwrap();
        if planar {
            writeln!(
                file,
                "#{point}=IFCCARTESIANPOINT(({x}.,{y}.));\n\
                #{direction}=IFCDIRECTION(({dx}.,{dy}.));\n\
                #{axis}=IFCAXIS2PLACEMENT2D(#{point},#{direction});"
            )
            .unwrap();
        } else {
            writeln!(
                file,
                "#{point}=IFCCARTESIANPOINT(({x}.,{y}.,{z}.));\n\
                #{direction}=IFCDIRECTION(({dx}.,{dy}.,0.));\n\
                #{axis}=IFCAXIS2PLACEMENT3D(#{point},$,#{direction});"
            )
            .unwrap();
        }
    }
    file.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    file
}

// Independent integer oracle, applying each local frame to a point from leaf
// to root. In particular there is no matrix multiplication in the oracle.
fn apply_chain(links: &[Placement], planar: bool, mut p: [i32; 3]) -> Point3<f64> {
    for &(x, y, z, rotation) in links.iter().rev() {
        let (cos, sin) = ROTATIONS[rotation];
        p = [
            cos * p[0] - sin * p[1] + x,
            sin * p[0] + cos * p[1] + y,
            p[2] + if planar { 0 } else { z },
        ];
    }
    Point3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2]))
}

proptest! {
    #![proptest_config(super::config())]

    // #2256, #10435: relatives are composed in order and remain independent
    // of the omitted ancestor frame, even after the world cache is populated.
    #[test]
    fn placement_chain_matches_point_composition(
        links in proptest::collection::vec((-100i32..100, -100i32..100, -100i32..100, 0usize..4), 2..50),
        planar in any::<bool>(),
        point in proptest::array::uniform3(-100i32..100),
        base_choice in 0usize..50,
    ) {
        let file = placement_file(&links, planar);
        let mut decoder = EntityDecoder::new(&file);
        let base_index = base_choice % (links.len() - 1);
        let base = decoder.decode_by_id((4 * base_index + 1) as u32).unwrap();
        let leaf = decoder.decode_by_id((4 * links.len() - 3) as u32).unwrap();
        let p = Point3::new(f64::from(point[0]), f64::from(point[1]), f64::from(point[2]));
        let world = resolve_chain(&leaf, &mut decoder).map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert_eq!(world.transform_point(&p), apply_chain(&links, planar, point));

        let relative = resolve_chain_relative(&leaf, &base, &mut decoder)
            .map_err(|e| TestCaseError::fail(e.to_string()))?;
        prop_assert_eq!(relative.transform_point(&p), apply_chain(&links[base_index + 1..], planar, point));
    }
}
