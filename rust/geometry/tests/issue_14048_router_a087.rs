// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048 (A087): router annotation fills, shared item-dedup keys and failure
//! attribution, observed through the public API.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{
    aggregate_diagnostics, count_attributed_products, BoolFailure, BoolFailureReason, BoolOp,
    ClassificationStats, GeometryRouter, Mesh, RectFastStats, RouterConfig,
};
use rustc_hash::FxHashMap;

/// One `IfcAnnotation` whose `Annotation2D` fill has the given outer ring.
fn annotation_fill(ring: &[(f64, f64)]) -> String {
    let mut source = String::new();
    let mut refs = Vec::new();
    for (i, (x, y)) in ring.iter().enumerate() {
        source.push_str(&format!("#{}=IFCCARTESIANPOINT(({x:.1},{y:.1}));", i + 1));
        refs.push(format!("#{}", i + 1));
    }
    refs.push("#1".into());
    source.push_str(&format!(
        "#100=IFCPOLYLINE(({}));#101=IFCANNOTATIONFILLAREA(#100,$);\
         #102=IFCSHAPEREPRESENTATION($,'Annotation','Annotation2D',(#101));\
         #103=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));\
         #104=IFCCARTESIANPOINT((0.,0.,0.));#105=IFCAXIS2PLACEMENT3D(#104,$,$);\
         #106=IFCLOCALPLACEMENT($,#105);\
         #107=IFCANNOTATION('0000000000000000000000',$,'fill',$,$,#106,#103);",
        refs.join(",")
    ));
    source
}

fn fill_mesh(ring: &[(f64, f64)]) -> Mesh {
    let source = annotation_fill(ring);
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(107).unwrap();
    let parts = GeometryRouter::new()
        .process_element_with_submeshes(&entity, &mut decoder)
        .unwrap();
    assert_eq!(parts.sub_meshes.len(), 1);
    parts.sub_meshes[0].mesh.clone()
}

fn shoelace(ring: &[(f64, f64)]) -> f64 {
    (0..ring.len())
        .map(|i| {
            let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
            a.0 * b.1 - b.0 * a.1
        })
        .sum::<f64>()
        * 0.5
}

/// #14048: the fill normal used to come from the vertex farthest from the
/// first edge. On a concave ring that vertex can sit on the reflex side, so
/// the counter-clockwise quad below was emitted with a -Z normal while its
/// ring-order triangles face +Z: lit from behind. Every triangle must face its
/// own vertex normals, in both ring orientations, on the quad fast path and on
/// the general triangulator.
#[test]
fn concave_annotation_fill_normals_face_their_triangles() {
    let quad = [(0., 0.), (1., 0.), (2., -5.), (3., 1.)];
    let pentagon = [(0., 0.), (1., 0.), (2., -5.), (3., 1.), (-1., 1.)];
    for ring in [&quad[..], &pentagon[..]] {
        for reversed in [false, true] {
            let mut ring = ring.to_vec();
            if reversed {
                ring[1..].reverse();
            }
            let mesh = fill_mesh(&ring);
            let mut area = 0.;
            for tri in mesh.indices.chunks_exact(3) {
                let at = |i: u32, values: &[f32]| {
                    let i = i as usize * 3;
                    nalgebra::Vector3::new(values[i] as f64, values[i + 1] as f64, values[i + 2] as f64)
                };
                let (a, b, c) = (at(tri[0], &mesh.positions), at(tri[1], &mesh.positions), at(tri[2], &mesh.positions));
                let cross = (b - a).cross(&(c - a));
                area += cross.norm() * 0.5;
                for &i in tri {
                    assert!(
                        cross.dot(&at(i, &mesh.normals)) > 0.,
                        "{ring:?}: triangle {tri:?} faces away from its vertex normal"
                    );
                }
            }
            let expected = shoelace(&ring).abs();
            assert!((area - expected).abs() < 1e-5, "{ring:?}: area {area}, expected {expected}");
            // The normal follows the authored winding: +Z counter-clockwise.
            let z = mesh.normals[2] as f64;
            assert_eq!(z.signum(), shoelace(&ring).signum(), "{ring:?}: normal {z}");
        }
    }
}

/// The #7781 small solid-solid cut, a pocket in the end of a beam of 8 m3.
const SMALL_CUT: &str = "#1=IFCBLOCK($,12.5,0.8,0.8);\
    #2=IFCCARTESIANPOINT((12.375,0.2,0.2));#3=IFCAXIS2PLACEMENT3D(#2,$,$);\
    #4=IFCBLOCK(#3,0.25,0.125,0.125);\
    #5=IFCBOOLEANRESULT(.DIFFERENCE.,#1,#4);\
    #6=IFCCARTESIANPOINT((0.,0.,0.));#7=IFCAXIS2PLACEMENT3D(#6,$,$);#8=IFCLOCALPLACEMENT($,#7);\
    #9=IFCSHAPEREPRESENTATION($,'Body','CSG',(#5));#10=IFCPRODUCTDEFINITIONSHAPE($,$,(#9));\
    #11=IFCBEAM('0000000000000000000011',$,'beam',$,$,#8,#10,$,$);";

fn expected_volume(skip_small_cuts: bool) -> f64 {
    if skip_small_cuts { 8.0 } else { 7.998_046_875 }
}

fn boolean_volume(router: &GeometryRouter) -> f64 {
    let mut decoder = EntityDecoder::new(SMALL_CUT);
    let beam = decoder.decode_by_id(11).unwrap();
    mesh_volume(&router.process_element_with_voids(&beam, &mut decoder, &FxHashMap::default()).unwrap())
}

/// #14048: the shared item-dedup key folded quality, scale, RTC and frame
/// policy but not `skip_small_cuts`, so a Boolean item meshed under one cut
/// policy was replayed under the other. Two routers sharing one cache, and one
/// router toggled between batches (what `IfcAPI.setSkipSmallCuts` documents),
/// must each mesh their own policy, in either order.
#[test]
fn shared_item_dedup_keeps_small_cut_policies_apart() {
    for first in [true, false] {
        let cache = GeometryRouter::new_dedup_cache();
        for skip_small_cuts in [first, !first] {
            let mut router = GeometryRouter::from_config(RouterConfig {
                skip_small_cuts,
                local_frame: Some(false),
                ..RouterConfig::default()
            });
            router.enable_content_dedup_shared(cache.clone());
            let actual = boolean_volume(&router);
            assert!(
                (actual - expected_volume(skip_small_cuts)).abs() < 1e-4,
                "shared cache, first={first}, skip_small_cuts={skip_small_cuts}: volume {actual}"
            );
        }

        let mut router = GeometryRouter::from_config(RouterConfig {
            skip_small_cuts: first,
            local_frame: Some(false),
            ..RouterConfig::default()
        });
        router.enable_content_dedup_shared(GeometryRouter::new_dedup_cache());
        for skip_small_cuts in [first, !first, first] {
            router.set_skip_small_cuts(skip_small_cuts);
            let actual = boolean_volume(&router);
            assert!(
                (actual - expected_volume(skip_small_cuts)).abs() < 1e-4,
                "toggled router, first={first}, skip_small_cuts={skip_small_cuts}: volume {actual}"
            );
        }
    }
}

/// #14048: a product key whose record list is empty (left by a merge that
/// extends an `or_default` entry) is not a failing product. It used to count,
/// reporting one failing product beside zero failures.
#[test]
fn an_empty_failure_bucket_is_not_a_failing_product() {
    let failure = || BoolFailure::new(BoolOp::Difference, BoolFailureReason::OperandTooLarge { polys_a: 1, polys_b: 1 });
    let mut failures: FxHashMap<u32, Vec<BoolFailure>> = FxHashMap::default();
    failures.insert(7, Vec::new());
    assert_eq!(count_attributed_products(&failures), 0);
    let diagnostics = aggregate_diagnostics(
        ClassificationStats::default(),
        &failures,
        &FxHashMap::default(),
        RectFastStats::default(),
        8,
        0,
        &FxHashMap::default(),
        (0, Vec::new()),
    );
    assert_eq!((diagnostics.total_csg_failures, diagnostics.products_with_failures), (0, 0));

    failures.insert(9, vec![failure(), failure()]);
    assert_eq!(count_attributed_products(&failures), 1);
}
