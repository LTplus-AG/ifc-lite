// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
//! #14048 (B259): the retained source oracles fail closed on degenerate sources and keep
//! their precision on georeferenced, rotated and anisotropic frames. m4-band-appearance's
//! wall #22 is x 0..2, y 0..0.6, z 0..3: 3.6 m3.
use ifc_lite_core::SourceBundle;
use ifc_lite_geometry::analytic::AnalyticCurveSegment;
use ifc_lite_processing::{element::retained_runtime::canonical_type_maps, extract_analytic_quantity_sources, AnalyticQuantitySources};
use ifc_lite_retained_native::oracle::{layers, normals::{check_mesh, Surface}, openings, type_maps};
use std::f64::consts::PI;

const WALL: &str = include_str!("../../../tests/fixtures/synthetic-retained/m4-band-appearance.ifc");
const CURVED_WALL: &str = include_str!("../../../tests/fixtures/synthetic-retained/f-a-curved.ifc");
const IDENTITY: [f64; 16] = [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];

fn with(extra: &str) -> String { WALL.replace("ENDSEC;\nEND-ISO", &format!("{extra}ENDSEC;\nEND-ISO")) }
fn sources(text: &str) -> AnalyticQuantitySources { extract_analytic_quantity_sources(text.as_bytes(), None) }
/// An opening #id+7 with `profile`, placed at `origin` and extruded `depth` along `axis`.
fn opening(id: u32, profile: &str, origin: &str, axis: &str, depth: f64) -> String {
    format!("#{id}=IFCCARTESIANPOINT(({origin}));\n#{a}=IFCDIRECTION(({axis}));\n#{b}=IFCDIRECTION((1.,0.,0.));\n\
#{c}=IFCAXIS2PLACEMENT3D(#{id},#{a},#{b});\n#{d}=IFCEXTRUDEDAREASOLID({profile},#{c},#3,{depth});\n\
#{e}=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#{d}));\n#{f}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{e}));\n\
#{g}=IFCOPENINGELEMENT('{id:0>22}',$,$,$,$,#9,#{f},$,.OPENING.);\n#{h}=IFCRELVOIDSELEMENT('{h:0>22}',$,$,$,#22,#{g});\n",
        a = id + 1, b = id + 2, c = id + 3, d = id + 4, e = id + 5, f = id + 6, g = id + 7, h = id + 8)
}
/// Through the wall along +Y, its profile in XZ (local Y is world -Z).
fn across(id: u32, profile: &str) -> String { opening(id, profile, "0.,-0.1,0.", "0.,1.,0.", 0.8) }
const VERTICAL_PROFILE: &str = "#8010=IFCCARTESIANPOINT((1.,0.3));\n#8011=IFCAXIS2PLACEMENT2D(#8010,$);\n#8012=IFCRECTANGLEPROFILEDEF(.AREA.,$,#8011,0.5,0.2);\n";
const WINDOW: &str = "#8000=IFCCARTESIANPOINT((1.,-1.5));\n#8001=IFCAXIS2PLACEMENT2D(#8000,$);\n#8002=IFCRECTANGLEPROFILEDEF(.AREA.,$,#8001,1.,1.);\n";

#[test]
fn issue_14048_a_georeferenced_sliver_is_judged_from_its_local_edges() {
    // Along the x axis, where a floor (+z) and a wall (-y) meet; the 1e-15 facet noise points at
    // the wall. Locally a sliver: either plane's normal is a true answer for it. Rotated and
    // moved 5,000 km, rounding the absolute world points gave it a nanometre of width, so the
    // facet's wall was required and the floor normal failed by a right angle.
    let mut frame = [0.8, 0.6, 0., 0., -0.6, 0.8, 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];
    let positions = [0., 0., 0., 1., 0., 0., 0.5, 0., 1e-15];
    let floor: Vec<f64> = [0., 0., 1.].repeat(3);
    for translation in [0., 5_000_000.] {
        frame[12] = translation; frame[13] = -translation;
        let origin = [translation, -translation, 0.];
        let planes = [Surface::Plane { origin, normal: [0.6, -0.8, 0.] }, Surface::Plane { origin, normal: [0., 0., 1.] }];
        let check = check_mesh(&positions, &[0, 1, 2], &frame, &floor, &planes).unwrap();
        assert_eq!((check.unattributed, check.planar_radians), (0, 0.), "translation {translation}: {check:?}");
    }
}

#[test]
fn issue_14048_an_unattributed_corner_is_not_also_planar() {
    let source = [Surface::Plane { origin: [0.; 3], normal: [0., 0., 1.] }];
    let normals = [0., 0., 1.].repeat(3);
    let off_plane = [0., 0., 2e-6, 1., 0., 2e-6, 0., 1., 2e-6];
    let check = check_mesh(&off_plane, &[0, 1, 2], &IDENTITY, &normals, &source).unwrap();
    assert_eq!((check.corners, check.unattributed, check.planar, check.curved, check.flat), (3, 3, 0, 0, 0), "{check:?}");
}

/// A circular column, centre (1, 0.3), radius 0.3, 3 m tall: 0.27π m3.
fn column() -> AnalyticQuantitySources {
    sources(&WALL.replace("IFCRECTANGLEPROFILEDEF(.AREA.,$,#17,2.,0.6)", "IFCCIRCLEPROFILEDEF(.AREA.,$,#17,0.3)"))
}
fn edit_arcs(sources: &mut AnalyticQuantitySources, edit: impl Fn(&mut f64, &mut f64)) {
    for definition in &mut sources.extrusion_definitions.sources {
        for boundary in &mut definition.source.profile.as_mut().unwrap().loops {
            for segment in &mut boundary.segments {
                if let AnalyticCurveSegment::Arc { radius, sweep_angle, .. } = segment { edit(radius, sweep_angle); }
            }
        }
    }
}

#[test]
fn issue_14048_a_degenerate_prism_source_has_no_volume() {
    let hand = 0.27 * PI;
    let volume = openings::prism_result_volume(&column(), 22, &[]).expect("the authored column");
    assert!((volume - hand).abs() < 1e-12, "{volume} vs {hand}");
    // A zero sweep or radius once integrated to an exact zero, a negative depth to a column
    // hung below the profile: each a confident volume for a source that sweeps nothing.
    for (r, sweep) in [(0.3, 0.), (0., 2. * PI), (-0.3, 2. * PI)] {
        let mut bad = column();
        edit_arcs(&mut bad, |radius, sweep_angle| { *radius = r; *sweep_angle = sweep; });
        assert_eq!(openings::prism_result_volume(&bad, 22, &[]), None, "radius {r}, sweep {sweep}");
    }
    for depth in [-3., 0., f64::NAN] {
        let mut bad = column();
        bad.extrusion_definitions.sources[0].source.depth = Some(depth);
        assert_eq!(openings::prism_result_volume(&bad, 22, &[]), None, "depth {depth}");
    }
}

#[test]
fn issue_14048_a_georeferenced_prism_cut_keeps_its_profile_precision() {
    // A 0.5 x 0.2 opening through the wall's height: 3.6 - 0.3 = 3.3 m3, wherever it stands.
    let text = with(&format!("{VERTICAL_PROFILE}{}", opening(8100, "#8012", "0.,0.,0.", "0.,0.,1.", 3.)));
    let local = sources(&text);
    let hand = 3.6 - 0.5 * 0.2 * 3.;
    let volume = openings::prism_result_volume(&local, 22, &[8107]).expect("parallel prisms");
    assert!((volume - hand).abs() < 1e-12, "{volume} vs {hand}");
    let mut moved = local;
    for instance in moved.extrusion_definitions.instances.values_mut().flatten() {
        let m = instance.world_from_source.as_mut().unwrap();
        m[12] += 2_600_000.123; m[13] += 1_200_000.456;
    }
    let volume = openings::prism_result_volume(&moved, 22, &[8107]).expect("georeferenced parallel prisms");
    assert!((volume - hand).abs() <= 1e-12 * hand, "{volume} vs {hand}");
}

#[test]
fn issue_14048_an_arc_stretched_by_an_anisotropic_frame_meets_the_chord_height() {
    // The r 0.3 circle across the wall, scaled about its centre (1, 1.5) by 0.25 in X and 4 in
    // Z: an ellipse of semi-axes 0.075 and 1.2, still 0.09π m2. Chords sized for the X axis
    // alone (61) inscribed 0.18% less than the arc; sized for its 1.2 m axis they are capped at
    // 128, whose documented deficit is 4e-4 of the removed volume.
    let circle = "#8000=IFCCARTESIANPOINT((1.,-1.5));\n#8001=IFCAXIS2PLACEMENT2D(#8000,$);\n#8002=IFCCIRCLEPROFILEDEF(.AREA.,$,#8001,0.3);\n";
    let mut stretched = sources(&with(&format!("{circle}{}", across(8100, "#8002"))));
    for instance in stretched.extrusion_definitions.instances.get_mut(&8107).unwrap() {
        instance.world_from_source = Some([0.25, 0., 0., 0., 0., 1., 0., 0., 0., 0., 4., 0., 0.75, 0., -4.5, 1.]);
    }
    let e = openings::expected(&stretched, 22, &[8107]).expect("an arc cutter is modelled");
    assert!(e.curved);
    let removed = PI * 0.09 * 0.6;
    let deficit = (e.result_volume.expect("section net") - (3.6 - removed)) / removed;
    assert!(deficit > 0. && deficit <= 4.1e-4, "polygon deficit {deficit}");
}

#[test]
fn issue_14048_an_oblique_cut_has_a_section_volume_and_an_unmodelled_one_bounds_only() {
    // Across the wall's axis the parallel-prism integral refuses; the section net does not.
    let text = with(&format!("{WINDOW}{}", across(8100, "#8002")));
    let s = sources(&text);
    assert_eq!(openings::prism_result_volume(&s, 22, &[8107]), None);
    let e = openings::expected(&s, 22, &[8107]).expect("an oblique opening");
    assert!((e.result_volume.expect("section fallback") - 3.).abs() < 1e-10 && !e.curved, "{e:?}");
    // A cutter with a void is two loops: neither integral models it, and only the bounds
    // remain. Square x 0.5..1.5, z 1..2 less x 0.8..1.2, z 1.3..1.7: 0.84 m2, 0.8 m deep.
    let ring = |id: u32, [x0, y0, x1, y1]: [f64; 4]| format!(
        "#{id}=IFCCARTESIANPOINT(({x0},{y0}));\n#{a}=IFCCARTESIANPOINT(({x1},{y0}));\n#{b}=IFCCARTESIANPOINT(({x1},{y1}));\n\
#{c}=IFCCARTESIANPOINT(({x0},{y1}));\n#{d}=IFCPOLYLINE((#{id},#{a},#{b},#{c},#{id}));\n", a = id + 1, b = id + 2, c = id + 3, d = id + 4);
    let voided = format!("{}{}#8010=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#8004,(#8009));\n",
        ring(8000, [0.5, -1., 1.5, -2.]), ring(8005, [0.8, -1.3, 1.2, -1.7]));
    let e = openings::expected(&sources(&with(&format!("{voided}{}", across(8100, "#8010")))), 22, &[8107])
        .expect("nominal bounds");
    assert_eq!(e.result_volume, None, "{e:?}");
    let [low, high] = e.volume_bounds;
    assert!((high - 3.6).abs() < 1e-12 && (low - (3.6 - 0.84 * 0.8)).abs() < 1e-9, "{e:?}");
}

#[test]
fn issue_14048_a_rotated_type_map_bbox_bounds_its_shape_not_its_local_box() {
    // A right triangle (0,0) (1,0) (0,1), 1 m tall, its map origin turned 30 degrees about Z.
    // Its vertices bound x -0.5..cos30, y 0..cos30; the turned local unit box reached y 1.366.
    let text = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);#4=IFCUNITASSIGNMENT((#3));
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#6=IFCDIRECTION((0.,0.,1.));
#40=IFCCARTESIANPOINT((0.,0.));#41=IFCCARTESIANPOINT((1.,0.));#42=IFCCARTESIANPOINT((0.,1.));
#43=IFCPOLYLINE((#40,#41,#42,#40));#7=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#43);
#8=IFCEXTRUDEDAREASOLID(#7,#2,#6,1.);
#9=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#8));
#30=IFCDIRECTION((0.8660254037844386,0.5,0.));#31=IFCAXIS2PLACEMENT3D(#1,#6,#30);
#10=IFCREPRESENTATIONMAP(#31,#9);
#11=IFCPROJECT('p',$,$,$,$,$,$,(#5),#4);
#20=IFCBOILERTYPE('t',$,'Orphan',$,$,$,(#10),$,$,.NOTDEFINED.);
ENDSEC;END-ISO-10303-21;";
    let maps = canonical_type_maps(&SourceBundle::new(text.as_bytes().to_vec()));
    let actual = type_maps::expected(text.as_bytes(), &sources(text), &maps[&20]).unwrap().expect("orphan type #20");
    assert!((actual.volume - 0.5).abs() < 1e-12, "{actual:?}");
    let c = 3f64.sqrt() / 2.;
    for (a, b) in actual.bbox.unwrap().into_iter().zip([-0.5, 0., 0., c, c, 1.]) {
        assert!((a - b).abs() < 1e-12, "{actual:?}");
    }
}

// Review round 2 (#14127). Each case failed on the first round's head.

#[test]
fn issue_14048_a_georeferenced_sliver_cut_stays_inside_m3() {
    // A 2.2 x 0.8 cut centred (1, 0.4001) through the full height leaves the wall's y 0..1e-4:
    // 2 x 1e-4 x 3 = 6e-4 m3. 5,000 km north, composing each frame's translation at world
    // magnitude before subtracting cost 3.9e-6 of it, past the 1e-6 M3 limit.
    let profile = "#8010=IFCCARTESIANPOINT((1.,0.4001));\n#8011=IFCAXIS2PLACEMENT2D(#8010,$);\n#8012=IFCRECTANGLEPROFILEDEF(.AREA.,$,#8011,2.2,0.8);\n";
    let mut moved = sources(&with(&format!("{profile}{}", opening(8100, "#8012", "0.,0.,0.", "0.,0.,1.", 3.))));
    for instance in moved.extrusion_definitions.instances.values_mut().flatten() {
        instance.world_from_source.as_mut().unwrap()[13] += 5_000_000.;
    }
    let hand = 2. * (0.4001 - 0.8 / 2.) * 3.;
    let volume = openings::prism_result_volume(&moved, 22, &[8107]).expect("georeferenced parallel prisms");
    assert!(((volume - hand) / hand).abs() <= 1e-9, "{volume} vs {hand}");
}

#[test]
fn issue_14048_an_arc_without_a_frame_or_a_profile_without_loops_has_no_volume() {
    // A zero x-axis, or a normal along it, spans no circle: its "column" integrated to an
    // authoritative 0 m3 against nominal bounds of 0.27 pi.
    for (normal, x_axis) in [([0., 0., 1.], [0.; 3]), ([1., 0., 0.], [1., 0., 0.])] {
        let mut bad = column();
        for boundary in &mut bad.extrusion_definitions.sources[0].source.profile.as_mut().unwrap().loops {
            for segment in &mut boundary.segments {
                if let AnalyticCurveSegment::Arc { normal: n, x_axis: x, .. } = segment { *n = normal; *x = x_axis; }
            }
        }
        assert_eq!(openings::prism_result_volume(&bad, 22, &[]), None, "normal {normal:?}, x {x_axis:?}");
        assert_eq!(openings::expected(&bad, 22, &[]).and_then(|e| e.result_volume), None, "normal {normal:?}, x {x_axis:?}");
    }
    let mut empty = column();
    empty.extrusion_definitions.sources[0].source.profile.as_mut().unwrap().loops.clear();
    assert_eq!(openings::prism_result_volume(&empty, 22, &[]), None);
}

#[test]
fn issue_14048_overflowing_finite_sources_have_no_expectation() {
    // A 1e308 placement plus a 1e308 depth: every input finite, the top at infinity.
    let mut far = sources(WALL);
    far.extrusion_definitions.sources[0].source.depth = Some(1e308);
    for instance in far.extrusion_definitions.instances.values_mut().flatten() {
        instance.world_from_source.as_mut().unwrap()[14] = 1e308;
    }
    assert!(openings::expected(&far, 22, &[]).is_none());
}

#[test]
fn issue_14048_incidence_does_not_depend_on_the_frame_translation() {
    let normals = [0., 0., 1.].repeat(3);
    let mut frame = IDENTITY;
    for (z, translation, attributed) in [(0.9999e-6, 0., true), (0.9999e-6, 5_000_000., true), (2e-6, 0., false), (2e-6, 1e20, false)] {
        frame[14] = translation;
        let positions = [0., 0., z, 1., 0., z, 0., 1., z];
        let plane = [Surface::Plane { origin: [0., 0., translation], normal: [0., 0., 1.] }];
        let check = check_mesh(&positions, &[0, 1, 2], &frame, &normals, &plane).unwrap();
        assert_eq!(check.unattributed == 0, attributed, "z {z} at {translation}: {check:?}");
    }
}

#[test]
fn issue_14048_a_sliver_whose_noise_faces_no_plane_is_still_attributed() {
    // The floor/wall edge sliver with its 1e-15 noise flipped: the facet faces +y, away from
    // the wall and across the floor, so it selects neither, yet both are incident to it.
    let positions = [0., 0., 0., 1., 0., 0., 0.5, 0., -1e-15];
    let planes = [Surface::Plane { origin: [0.; 3], normal: [0., -1., 0.] }, Surface::Plane { origin: [0.; 3], normal: [0., 0., 1.] }];
    let check = check_mesh(&positions, &[0, 1, 2], &IDENTITY, &[0., 0., 1.].repeat(3), &planes).unwrap();
    assert_eq!((check.unattributed, check.planar, check.planar_radians), (0, 3, 0.), "{check:?}");
    // An incident sliver still fails a normal that is neither plane's.
    let check = check_mesh(&positions, &[0, 1, 2], &IDENTITY, &[1., 0., 0.].repeat(3), &planes).unwrap();
    assert!(check.planar_radians > 1., "{check:?}");
}

#[test]
fn issue_14048_an_empty_mesh_and_an_unreferenced_nan_vertex_are_checked_by_what_is_referenced() {
    let plane = [Surface::Plane { origin: [0.; 3], normal: [0., 0., 1.] }];
    let empty = check_mesh(&[], &[], &IDENTITY, &[], &plane).unwrap();
    assert_eq!((empty.corners, empty.unattributed, empty.surface_indices.len()), (0, 0, 0));
    let positions = [0., 0., 0., 1., 0., 0., 0., 1., 0., f64::NAN, 0., 0.];
    let check = check_mesh(&positions, &[0, 1, 2], &IDENTITY, &[0., 0., 1.].repeat(3), &plane).unwrap();
    assert_eq!((check.corners, check.planar, check.planar_radians), (3, 3, 0.));
    assert!(check_mesh(&positions, &[0, 1, 3], &IDENTITY, &[0., 0., 1.].repeat(3), &plane).is_err(), "a referenced NaN vertex");
}

fn add_second_wall(pair: &mut AnalyticQuantitySources, distance: f64) {
    let parts = pair.extrusion_definitions.instances.get_mut(&22).unwrap();
    let mut second = parts[0].clone();
    second.world_from_source.as_mut().unwrap()[14] += distance;
    parts.push(second);
}

#[test]
fn issue_14127_a_second_host_must_not_lose_its_depth_in_the_first_hosts_frame() {
    for distance in [5_000_000.0_f64, -5_000_000., 1e16, -1e16, 1e20, -1e20] {
        let mut pair = sources(WALL);
        add_second_wall(&mut pair, distance);
        let volume = openings::prism_result_volume(&pair, 22, &[]);
        if distance.abs() >= 1e16 {
            // The projected depth rounds from 3 m to 4 m or zero.
            assert_eq!(volume, None, "offset {distance}");
        } else {
            assert!((volume.unwrap() - 7.2).abs() < 1e-9, "offset {distance}");
        }
    }
}

#[test]
fn issue_14127_a_cut_between_adjacent_cap_coordinates_still_removes_volume() {
    let text = with(&format!("{VERTICAL_PROFILE}{}", opening(8100, "#8012", "0.,0.,0.", "0.,0.,1.", 1.)));
    // At 2^52 the first metre of the second wall has no representable midpoint.
    // The same opening just touching either end must remove nothing.
    let distance = 2.0_f64.powi(52);
    for (offset, expected) in [(0., 7.1), (-1., 7.2), (3., 7.2)] {
        let mut pair = sources(&text);
        add_second_wall(&mut pair, distance);
        let cutter = &mut pair.extrusion_definitions.instances.get_mut(&8107).unwrap()[0];
        cutter.world_from_source.as_mut().unwrap()[14] += distance + offset;
        let volume = openings::prism_result_volume(&pair, 22, &[8107]).expect("exact cap heights");
        assert!((volume - expected).abs() < 1e-9, "offset {offset}, volume {volume}");
    }
}

#[test]
fn issue_14127_translated_curved_layer_center_keeps_local_precision_at_world_1e9() {
    // Shift the curved wall's axis circle center and host solid by a non-dyadic local
    // offset (0.1, 0.2). Translating the placement to world X = 1e9 previously rounded
    // (1e9 + 0.1) - 1e9 by ~9.5e-8 > 1e-9, failing sector() with curved_not_a_sector.
    let local = CURVED_WALL
        .replace("#24=IFCCARTESIANPOINT((0.,0.));", "#24=IFCCARTESIANPOINT((0.1,0.2));")
        .replace(
            "#52=IFCEXTRUDEDAREASOLID(#51,#2,#3,3.);",
            "#9000=IFCCARTESIANPOINT((0.1,0.2,0.));\n#9001=IFCAXIS2PLACEMENT3D(#9000,$,$);\n#52=IFCEXTRUDEDAREASOLID(#51,#9001,#3,3.);",
        )
        .replace("#57=IFCCARTESIANPOINT((10.5,0.));", "#57=IFCCARTESIANPOINT((10.6,0.2));");
    let baseline = layers::expected(local.as_bytes(), &sources(&local), 55)
        .expect("untranslated curved wall expectation");
    assert!(baseline.curved && baseline.volumes.len() == 3);

    for (label, axis_dir) in [("translated", "$"), ("translated_rotated", "#9012")] {
        let placement = format!(
            "#9010=IFCCARTESIANPOINT((1000000000.,0.,0.));\n\
             #9012=IFCDIRECTION((0.,1.,0.));\n\
             #9011=IFCAXIS2PLACEMENT3D(#9010,$,{axis_dir});\n\
             #9=IFCLOCALPLACEMENT($,#9011);"
        );
        let moved = local.replace("#9=IFCLOCALPLACEMENT($,#2);", &placement);
        assert_ne!(moved, local);
        let got = layers::expected(moved.as_bytes(), &sources(&moved), 55)
            .unwrap_or_else(|| panic!("{label}: curved layer expectation lost at X=1e9"));
        assert!(got.curved);
        assert_eq!(got.volumes.len(), baseline.volumes.len());
        for (k, (a, b)) in got.volumes.iter().zip(&baseline.volumes).enumerate() {
            assert!((a - b).abs() < 1e-9, "{label} band {k}: {a} vs {b}");
        }
        assert!(
            (got.opened_volume - baseline.opened_volume).abs() < 1e-9,
            "{label} opened volume: {} vs {}",
            got.opened_volume,
            baseline.opened_volume
        );
    }
}
