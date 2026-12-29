// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use ifc_lite_core::build_entity_index;

/// Two squares below the grid, metres apart. The halves of each border.
fn small_pair() -> Mesh {
    let mut mesh = Mesh::new();
    let square = |x: f32| [[x, 0., 0.], [x + 4e-6, 0., 0.], [x + 4e-6, 4e-6, 0.], [x, 4e-6, 0.]].concat();
    mesh.positions = [square(0.), square(1.)].concat();
    mesh.indices = vec![0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
    mesh
}

pub(super) fn origin(parts: &[(usize, bool)]) -> SourceOrigin {
    let mut origin = SourceOrigin::default();
    let mut at = 0;
    for &(count, authored) in parts {
        origin.record(at, at + count, authored);
        at += count;
    }
    origin
}

#[test]
fn each_triangle_is_cleaned_by_its_own_origin() {
    for (parts, kept) in [
        ([(6, true), (6, true)], small_pair().indices),
        ([(6, true), (6, false)], small_pair().indices[..6].to_vec()),
        ([(6, false), (6, true)], small_pair().indices[6..].to_vec()),
        ([(6, false), (6, false)], vec![]),
    ] {
        let mut mesh = small_pair();
        origin(&parts).clean(&mut mesh);
        assert_eq!(mesh.indices, kept, "{parts:?}");
    }
}

#[test]
fn an_unknown_origin_counts_as_a_boolean_result() {
    let mut skipped = SourceOrigin::default();
    skipped.record(6, 12, true); // the first six indices were never recorded
    for origin in [SourceOrigin::default(), origin(&[(6, true)]), origin(&[(18, true)]), skipped] {
        let (mut mesh, mut grid) = (small_pair(), small_pair());
        origin.clean(&mut mesh);
        grid.clean_degenerate_watertight();
        assert_eq!((&mesh.indices, &mesh.positions), (&grid.indices, &grid.positions), "{origin:?}");
        assert!(mesh.indices.is_empty());
    }
}

#[test]
fn elements_without_a_boolean_item_allocate_no_ranges() {
    assert_eq!(origin(&[(3, true), (300, true)]).cut.capacity(), 0);
    let joined = origin(&[(3, true), (3, false), (3, false), (3, true)]).cut;
    assert_eq!((joined.len(), joined.first()), (1, Some(&(3..9))));
}

#[test]
fn a_loose_sheet_does_not_unseal_an_authored_corner() {
    // A closed tetrahedron with a 15 µm edge, then an open sheet on A-E.
    let mut mesh = Mesh::new();
    mesh.positions = vec![0., 0., 0., 1., 0., 0., 1., 1.5e-5, 0., 0., 0., 1., -1., 0., 0.];
    let solid = [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
    mesh.indices = solid.iter().chain(&[0, 3, 4]).copied().collect();
    for authored in [false, true] {
        let mut mesh = mesh.clone();
        origin(&[(12, true), (3, authored)]).clean(&mut mesh);
        assert_eq!(mesh.indices[..12], solid, "sheet authored: {authored}");
        assert_eq!(mesh.indices.len(), 15);
    }
    // With a 0.7 µm edge they are needles, which the backstop drops from a mesh
    // with an open sheet. They go here, as in the grid-based cleanup.
    mesh.positions[7] = 7e-7;
    let mut grid = mesh.clone();
    origin(&[(15, true)]).clean(&mut mesh);
    grid.clean_degenerate_watertight();
    assert_eq!(mesh.indices, grid.indices);
}

#[test]
fn a_kept_corner_does_not_split_the_side_beside_it() {
    // A side A-C, a flat sliver on it with its apex M 10 µm off, and a 12 µm
    // authored corner along A-M, with a wall. A split at M would use A-M twice.
    let mut mesh = Mesh::new();
    mesh.positions = vec![0., 0., 0., 1., 0., 0., 0.5, -1., 0., 1e-3, 1e-5, 0., 1e-3, 1e-5, 1.2e-5, 0., 0., 1.];
    let (side, sliver, corner, wall) = ([0, 1, 2], [1, 0, 3], [0, 3, 4], [0, 4, 5]);
    mesh.indices = [side, sliver, corner, wall].concat();
    origin(&[(12, true)]).clean(&mut mesh);
    assert_eq!(mesh.indices, [side, corner, wall].concat());
}

#[test]
fn a_corner_off_the_side_gives_no_piece_below_the_grid() {
    // M is 10 µm off A-C and a wall ends at A-M, so the split is wanted. The
    // 16 µm high triangle on A-C would give a 15.1 µm piece using A-M twice.
    let mut mesh = Mesh::new();
    mesh.positions = vec![0., 0., 0., 1., 0., 0., 1e-5, -1.6e-5, 0., 2e-5, 1e-5, 0., 0., 0., 1.];
    let (side, sliver, wall) = ([0, 1, 2], [1, 0, 3], [0, 3, 4]);
    mesh.indices = [side, sliver, wall].concat();
    origin(&[(9, true)]).clean(&mut mesh);
    assert_eq!(mesh.indices, [side, wall].concat());
}

#[test]
fn a_mapped_item_is_authored_when_its_whole_source_is() {
    let source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
        #1=IFCFACETEDBREP($);\n#2=IFCBOOLEANRESULT(.DIFFERENCE.,#1,#1);\n#3=IFCCSGSOLID(#2);\n\
        #10=IFCREPRESENTATIONMAP($,#11);\n#11=IFCSHAPEREPRESENTATION($,'Body','Brep',(#1,#1));\n\
        #20=IFCREPRESENTATIONMAP($,#21);\n#21=IFCSHAPEREPRESENTATION($,'Body','CSG',(#1,#2));\n\
        #30=IFCREPRESENTATIONMAP($,#31);\n#31=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#12));\n\
        #40=IFCREPRESENTATIONMAP($,#41);\n#41=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#12,#22));\n\
        #50=IFCREPRESENTATIONMAP($,#51);\n#51=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#1,#52));\n\
        #60=IFCREPRESENTATIONMAP($,#99);\n\
        #12=IFCMAPPEDITEM(#10,$);\n#22=IFCMAPPEDITEM(#20,$);\n#32=IFCMAPPEDITEM(#30,$);\n\
        #42=IFCMAPPEDITEM(#40,$);\n#52=IFCMAPPEDITEM(#50,$);\n#62=IFCMAPPEDITEM(#60,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let router = GeometryRouter::new();
    let mut decoder = EntityDecoder::with_index(source, build_entity_index(source));
    let mut origins = ItemOrigins::default();
    // #52 maps itself, and #60's representation is missing.
    for (id, authored) in [(1, true), (2, false), (3, false), (12, true), (22, false), (32, true), (42, false),
        (52, false), (62, false), (12, true)] {
        let item = decoder.decode_by_id(id).unwrap();
        assert_eq!(origins.authored(&item, &router, &mut decoder), authored, "#{id}");
    }
}

#[test]
fn compacting_duplicate_restored_needles_remaps_origin() {
    use crate::router::processing::SourceHygiene;

    let square = |x: f32| [[x, 0., 0.], [x + 4e-6, 0., 0.], [x + 4e-6, 4e-6, 0.], [x, 4e-6, 0.]].concat();
    // Large original triangle, a restored duplicate of it, and an independent
    // authored sub-grid corner (plus an optional boolean sub-grid corner).
    let make_mesh = |with_boolean_square: bool| {
        let mut positions = vec![0., 0., 0., 1., 0., 0., 0., 1., 0.];
        positions.extend(square(2.));
        if with_boolean_square {
            positions.extend(square(3.));
        }
        let mut mesh = Mesh::new();
        mesh.positions = positions;
        mesh.indices = if with_boolean_square {
            vec![0, 1, 2, 0, 1, 2, 3, 4, 5, 3, 5, 6, 7, 8, 9, 7, 9, 10]
        } else {
            vec![0, 1, 2, 0, 1, 2, 3, 4, 5, 3, 5, 6]
        };
        mesh.restored_needles = vec![1];
        mesh
    };

    // 1. All-authored mesh: Watertight keeps the independent sub-grid corner
    //    and VoidHost stays on authored host cleanup instead of BooleanOperand.
    let mut watertight = make_mesh(false);
    let mut watertight_origin = origin(&[(12, true)]);
    watertight.drop_duplicate_restored_needles_with_origin(&mut watertight_origin);
    assert_eq!(watertight.indices, vec![0, 1, 2, 3, 4, 5, 3, 5, 6]);
    assert!(watertight.restored_needles.is_empty());
    assert!(watertight_origin.all_authored(&watertight));

    let mut host = watertight.clone();
    assert!(SourceHygiene::Watertight.apply_by_origin(&mut watertight, &watertight_origin));
    assert_eq!(watertight.indices, vec![0, 1, 2, 3, 4, 5, 3, 5, 6]);

    SourceHygiene::VoidHost.apply_by_origin(&mut host, &watertight_origin);
    assert_eq!(host.indices, vec![0, 1, 2, 3, 4, 5, 3, 5, 6]);

    // 2. Mixed boolean + authored mesh: cut ranges shift with surviving
    //    triangles so the authored corner survives and the boolean one drops.
    let mut mixed = make_mesh(true);
    let mut mixed_origin = origin(&[(6, false), (6, true), (6, false)]);
    mixed.drop_duplicate_restored_needles_with_origin(&mut mixed_origin);
    assert_eq!(mixed.indices.len(), 15);
    assert_eq!(mixed_origin.len, 15);
    assert_eq!(mixed_origin.cut, vec![0..3, 9..15]);
    assert!(!mixed_origin.all_authored(&mixed));
    assert!(SourceHygiene::Watertight.apply_by_origin(&mut mixed, &mixed_origin));
    assert_eq!(mixed.indices, vec![0, 1, 2, 3, 4, 5, 3, 5, 6]);

    // 3. Unknown origin stays unknown even when compaction shrinks `indices`
    //    down to the stale `origin.len`.
    let mut unknown = make_mesh(false);
    let mut unknown_origin = origin(&[(9, true)]);
    unknown.drop_duplicate_restored_needles_with_origin(&mut unknown_origin);
    assert_eq!(unknown.indices.len(), 9);
    assert!(!unknown_origin.all_authored(&unknown));
    assert!(!SourceHygiene::Watertight.apply_by_origin(&mut unknown, &unknown_origin));
    assert_eq!(unknown.indices, vec![0, 1, 2]);
}
