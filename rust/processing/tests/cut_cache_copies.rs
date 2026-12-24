// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The cut cache end to end: three copies of one voided plate, renumbered and
//! placed with different rotations and translations, meshed with the cache
//! off and on. The representative (lowest id) must come out byte-identical;
//! the two copies, served by moving its cut, must match their own fresh cuts
//! within 1e-6 relative (vertex sets, surface area and volume).
//!
//! A second model puts the representative 36 km out and its copies near the
//! RTC origin: its absolute f32 rounding must not be moved onto them. A third
//! has only two copies, which are no group and are cut separately. The first
//! model also counts the cuts of a pass that excludes products.
//!
//! The on/off switch and the stats are process-global, so the tests hold
//! [`SWITCH`] while they run.

use ifc_lite_geometry::{cut_cache_set_enabled_override, take_cut_cache_stats};
use ifc_lite_processing::{process, ElementFilter, MeshData, ProcessingRequest, TessellationQuality};
use std::collections::BTreeMap;
use std::sync::Mutex;

static SWITCH: Mutex<()> = Mutex::new(());

const HEADER: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('cut_cache_copies.ifc','2026-11-16T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((1.,0.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCAXIS2PLACEMENT3D(#1,#3,#2);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('0000000000000000000P01',$,'Project',$,$,$,$,(#5),#7);
#9=IFCLOCALPLACEMENT($,#4);
";

/// One plate (2 x 0.3 x 0.2 m) with a 0.2 x 0.1 m hole through it, written
/// with its own entity numbers from `base`, placed at `location` with `axis`
/// and `ref_dir`. The opening is placed relative to the plate's placement.
fn plate(base: u32, location: [f64; 3], axis: [f64; 3], ref_dir: [f64; 3]) -> String {
    let n = |offset: u32| base + offset;
    let v = |p: [f64; 3]| format!("({:?},{:?},{:?})", p[0], p[1], p[2]);
    let guid = |kind: char| format!("00000000000000000{kind}{base:04}");
    format!(
        "#{p0}=IFCCARTESIANPOINT({loc});
#{p1}=IFCDIRECTION({axis});
#{p2}=IFCDIRECTION({refd});
#{p3}=IFCAXIS2PLACEMENT3D(#{p0},#{p1},#{p2});
#{p4}=IFCLOCALPLACEMENT(#9,#{p3});
#{p5}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,0.3);
#{p6}=IFCEXTRUDEDAREASOLID(#{p5},$,#{p7},0.2);
#{p7}=IFCDIRECTION((0.,0.,1.));
#{p8}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{p6}));
#{p9}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{p8}));
#{p10}=IFCPLATE('{gid}',$,'Plate',$,$,#{p4},#{p9},$,$);
#{p11}=IFCCARTESIANPOINT((0.5,0.,-0.5));
#{p12}=IFCAXIS2PLACEMENT3D(#{p11},$,$);
#{p13}=IFCLOCALPLACEMENT(#{p4},#{p12});
#{p14}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.2,0.1);
#{p15}=IFCEXTRUDEDAREASOLID(#{p14},$,#{p7},1.2);
#{p16}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{p15}));
#{p17}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{p16}));
#{p18}=IFCOPENINGELEMENT('{oid}',$,'Hole',$,$,#{p13},#{p17},$,.OPENING.);
#{p19}=IFCRELVOIDSELEMENT('{rid}',$,$,$,#{p10},#{p18});
",
        p0 = n(0), p1 = n(1), p2 = n(2), p3 = n(3), p4 = n(4), p5 = n(5), p6 = n(6), p7 = n(7),
        p8 = n(8), p9 = n(9), p10 = n(10), p11 = n(11), p12 = n(12), p13 = n(13), p14 = n(14),
        p15 = n(15), p16 = n(16), p17 = n(17), p18 = n(18), p19 = n(19),
        loc = v(location), axis = v(axis), refd = v(ref_dir),
        gid = guid('P'),
        oid = guid('O'),
        rid = guid('R'),
    )
}

const Z: [f64; 3] = [0.0, 0.0, 1.0];
const X: [f64; 3] = [1.0, 0.0, 0.0];
const QUARTER_TURN: [f64; 3] = [0.0, 1.0, 0.0];
const TILT_AXIS: [f64; 3] = [0.0, 0.6, 0.8];
const TILT_REF: [f64; 3] = [0.6, 0.48, -0.36];

/// A plate's entity base, location, axis and reference direction.
type Placed = (u32, [f64; 3], [f64; 3], [f64; 3]);

fn model_of(plates: &[Placed]) -> String {
    let mut ifc = HEADER.to_string();
    for &(base, location, axis, ref_dir) in plates {
        ifc += &plate(base, location, axis, ref_dir);
    }
    ifc += "ENDSEC;\nEND-ISO-10303-21;\n";
    ifc
}

fn model() -> String {
    model_of(&[
        (100, [0.0, 0.0, 0.0], Z, X),
        // A quarter turn about Z, moved.
        (200, [10.0, 5.0, 0.0], Z, QUARTER_TURN),
        // A general rotation: tilted about X, then turned about the new Z.
        (300, [-4.0, 7.0, 3.0], TILT_AXIS, TILT_REF),
    ])
}

const PLATES: [u32; 3] = [110, 210, 310];

fn meshes(bytes: &[u8], cache: bool) -> BTreeMap<u32, Vec<MeshData>> {
    meshes_with(bytes, cache, None)
}

fn meshes_with(bytes: &[u8], cache: bool, filter: Option<ElementFilter>) -> BTreeMap<u32, Vec<MeshData>> {
    cut_cache_set_enabled_override(Some(cache));
    let request = ProcessingRequest::full_pass()
        .quality(TessellationQuality::Low)
        .element_filter(filter.map(std::sync::Arc::new));
    let result = process(bytes, &request, &mut ());
    let mut by_id: BTreeMap<u32, Vec<MeshData>> = BTreeMap::new();
    for mesh in result.meshes {
        by_id.entry(mesh.express_id).or_default().push(mesh);
    }
    by_id
}

fn world(meshes: &[MeshData]) -> Vec<[f64; 3]> {
    meshes
        .iter()
        .flat_map(|m| {
            m.positions.chunks_exact(3).map(move |p| {
                [m.origin[0] + p[0] as f64, m.origin[1] + p[1] as f64, m.origin[2] + p[2] as f64]
            })
        })
        .collect()
}

/// Surface area and enclosed volume (divergence theorem) in world coordinates.
fn area_volume(meshes: &[MeshData]) -> (f64, f64) {
    let (mut area, mut volume) = (0.0, 0.0);
    for m in meshes {
        let w: Vec<[f64; 3]> = world(std::slice::from_ref(m));
        for t in m.indices.chunks_exact(3) {
            let [a, b, c] = [w[t[0] as usize], w[t[1] as usize], w[t[2] as usize]];
            let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            area += 0.5 * (cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2]).sqrt();
            volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0;
        }
    }
    (area, volume.abs())
}

fn nearest(from: &[[f64; 3]], to: &[[f64; 3]]) -> f64 {
    from.iter()
        .map(|p| {
            to.iter()
                .map(|q| ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt())
                .fold(f64::INFINITY, f64::min)
        })
        .fold(0.0, f64::max)
}

/// `cached` (cache on) against `fresh` (cache off) for element `id`: the same
/// mesh count and attributes, vertex sets within `gap` metres of each other,
/// area and volume within 1e-6 relative.
fn assert_matches_fresh(id: u32, fresh: &[MeshData], cached: &[MeshData], gap: f64) {
    assert_eq!(fresh.len(), cached.len(), "#{id}: mesh count");
    for (x, y) in fresh.iter().zip(cached) {
        assert_eq!((x.color, x.geometry_item_id), (y.color, y.geometry_item_id), "#{id}: attributes");
    }
    let (wa, wb) = (world(fresh), world(cached));
    let apart = nearest(&wa, &wb).max(nearest(&wb, &wa));
    assert!(apart <= gap, "#{id}: vertex sets {apart:e} m apart");
    let ((area_a, volume_a), (area_b, volume_b)) = (area_volume(fresh), area_volume(cached));
    assert!((area_a - area_b).abs() <= 1e-6 * area_a, "#{id}: area {area_a} vs {area_b}");
    assert!((volume_a - volume_b).abs() <= 1e-6 * volume_a, "#{id}: volume {volume_a} vs {volume_b}");
}

#[test]
fn copies_of_a_voided_plate_match_their_fresh_cuts() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = model().into_bytes();
    let _ = take_cut_cache_stats();
    let fresh = meshes(&bytes, false);
    let off = take_cut_cache_stats();
    assert_eq!(off.groups, 0, "cache off builds no groups: {off:?}");
    let cached = meshes(&bytes, true);
    let on = take_cut_cache_stats();
    cut_cache_set_enabled_override(None);
    assert_eq!((on.groups, on.grouped_hosts), (1, 3), "one group of three plates: {on:?}");
    assert!(on.served >= 2, "both copies served from the cache: {on:?}");
    assert_eq!((on.computed, on.computed_privately), (1, 0), "the cut is computed once: {on:?}");
    assert_eq!(on.declined, 0, "{on:?}");

    let rep = PLATES[0];
    let (a, b) = (&fresh[&rep], &cached[&rep]);
    assert_eq!(a.len(), b.len());
    for (x, y) in a.iter().zip(b) {
        assert_eq!((&x.positions, &x.normals, &x.indices, x.origin), (&y.positions, &y.normals, &y.indices, y.origin),
            "the representative is byte-identical");
    }

    let (rep_area, rep_volume) = area_volume(a);
    // 2 x 0.3 x 0.2 minus a 0.2 x 0.1 x 0.2 hole.
    assert!((rep_volume - (0.12 - 0.004)).abs() < 1e-4, "the representative is cut: {rep_volume}");
    for &id in &PLATES[1..] {
        let (a, b) = (&fresh[&id], &cached[&id]);
        let scale = world(a).iter().flatten().fold(1.0f64, |m, v| m.max(v.abs()));
        assert_matches_fresh(id, a, b, 1e-6 * scale);
        assert!((area_volume(b).0 - rep_area).abs() <= 1e-6 * rep_area, "#{id}: same area as the representative");
    }
}

/// #13741: a pass cancelled after its frame, before meshing, does not build
/// the model-wide cut cache the same model builds when it runs to the end.
#[test]
fn issue_13741_a_pass_cancelled_before_meshing_builds_no_cut_cache() {
    use ifc_lite_processing::{FrameEvent, ProcessingSink};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    struct CancelAtFrame(Arc<AtomicBool>);
    impl ProcessingSink for CancelAtFrame {
        fn on_frame(&mut self, _: &FrameEvent) { self.0.store(true, Ordering::Release); }
    }
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = model().into_bytes();
    cut_cache_set_enabled_override(Some(true));
    let _ = take_cut_cache_stats();
    let cancel = Arc::new(AtomicBool::new(false));
    let request = ProcessingRequest::full_pass().quality(TessellationQuality::Low).cancel(cancel.clone());
    let stopped = process(&bytes, &request, &mut CancelAtFrame(cancel.clone()));
    let cancelled = take_cut_cache_stats();
    meshes(&bytes, true);
    let complete = take_cut_cache_stats();
    cut_cache_set_enabled_override(None);
    assert!(cancel.load(Ordering::Acquire), "the pass never announced its frame");
    assert!(stopped.meshes.is_empty());
    assert_eq!(complete.groups, 1, "the complete pass builds the cache: {complete:?}");
    assert_eq!(cancelled.groups, 0, "the cancelled pass built the cache: {cancelled:?}");
}

/// The representative (lowest id) 36 km from the others, stored absolute: at
/// that distance an f32 coordinate is rounded to ~4 mm steps. Its copies near
/// the RTC origin must be cut afresh, not handed that rounding.
#[test]
fn a_far_representative_does_not_hand_its_rounding_to_near_copies() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = model_of(&[
        (100, [30000.0, 20000.0, 450.0], Z, X),
        (200, [7.0, 3.0, 0.5], TILT_AXIS, TILT_REF),
        (300, [14.0, 6.0, 1.0], Z, QUARTER_TURN),
        (400, [21.0, 0.0, 1.5], TILT_AXIS, TILT_REF),
        (500, [28.0, 3.0, 2.0], Z, X),
        (600, [35.0, 6.0, 2.5], Z, QUARTER_TURN),
    ])
    .into_bytes();
    let _ = take_cut_cache_stats();
    let fresh = meshes(&bytes, false);
    let _ = take_cut_cache_stats();
    let cached = meshes(&bytes, true);
    let on = take_cut_cache_stats();
    cut_cache_set_enabled_override(None);
    assert_eq!((on.groups, on.grouped_hosts), (1, 6), "one group of six plates: {on:?}");
    assert_eq!(on.declined, 5, "every copy is cut afresh: {on:?}");

    for id in [110, 210, 310, 410, 510, 610] {
        assert_matches_fresh(id, &fresh[&id], &cached[&id], 1e-5);
    }
}

/// Two copies are no group: each is cut afresh, so the cache-on output is the
/// cache-off output, byte for byte.
#[test]
fn a_pair_of_copies_is_cut_separately() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = model_of(&[(100, [0.0, 0.0, 0.0], Z, X), (200, [10.0, 5.0, 0.0], Z, QUARTER_TURN)]).into_bytes();
    let _ = take_cut_cache_stats();
    let fresh = meshes(&bytes, false);
    let _ = take_cut_cache_stats();
    let cached = meshes(&bytes, true);
    let on = take_cut_cache_stats();
    cut_cache_set_enabled_override(None);
    assert_eq!((on.groups, on.served, on.computed), (0, 0, 0), "no group: {on:?}");
    for id in [110, 210] {
        let (a, b) = (&fresh[&id], &cached[&id]);
        assert_eq!(a.len(), b.len(), "#{id}: mesh count");
        for (x, y) in a.iter().zip(b) {
            assert_eq!((&x.positions, &x.indices, x.origin), (&y.positions, &y.indices, y.origin), "#{id}: cut afresh");
        }
    }
}

/// #12313: each plate has the usual hole plus a second opening whose shape
/// cannot be meshed. The result is a successful return carrying a partial cut.
#[test]
fn partially_cut_plates_keep_each_copys_geometry_and_diagnostics() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let mut partial = String::new();
    for base in [100, 200, 300] {
        use std::fmt::Write;
        let id = |offset: u32| base + offset;
        writeln!(partial,
            "#{}=IFCSHAPEREPRESENTATION(#5,'Body','Point',(#1));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCOPENINGELEMENT('00000000000000000U{base:04}',$,'Unmeshable',$,$,#{},#{},$,.OPENING.);
#{}=IFCRELVOIDSELEMENT('00000000000000000R{:04}',$,$,$,#{},#{});",
            id(20), id(21), id(20), id(22), id(13), id(21), id(23), id(23), id(10), id(22),
        ).unwrap();
    }
    let model = model().replace("ENDSEC;\nEND-ISO-10303-21;", &format!("{partial}ENDSEC;\nEND-ISO-10303-21;"));
    let request = ProcessingRequest::full_pass().quality(TessellationQuality::Low);
    let _ = take_cut_cache_stats();
    cut_cache_set_enabled_override(Some(false));
    let off = process(model.as_bytes(), &request, &mut ());
    cut_cache_set_enabled_override(Some(true));
    let on = process(model.as_bytes(), &request, &mut ());
    let stats = take_cut_cache_stats();
    cut_cache_set_enabled_override(None);

    assert_eq!(off.meshes.iter().filter(|mesh| PLATES.contains(&mesh.express_id)).count(), PLATES.len());
    assert_eq!(on.meshes.len(), off.meshes.len());
    let diagnostics = off.stats.geometry_diagnostics.as_ref().expect("the fresh cuts report diagnostics");
    assert_eq!(diagnostics.hosts_with_openings, 3);
    assert!(diagnostics.total_unsupported_items >= 3, "the second openings cannot be meshed");
    assert_eq!(
        serde_json::to_value(off.stats.geometry_diagnostics).unwrap(),
        serde_json::to_value(on.stats.geometry_diagnostics).unwrap(),
        "cache mode must preserve the diagnostics of each partial cut",
    );
    for (fresh, cached) in off.meshes.iter().zip(&on.meshes) {
        if PLATES.contains(&fresh.express_id) {
            let volume = area_volume(std::slice::from_ref(fresh)).1;
            assert!((volume - 0.116).abs() < 1e-4, "the first opening was cut: {volume}");
        }
        assert_eq!(
            (fresh.express_id, &fresh.positions, &fresh.normals, &fresh.indices, fresh.origin),
            (cached.express_id, &cached.positions, &cached.normals, &cached.indices, cached.origin)
        );
    }
    assert_eq!((stats.groups, stats.served, stats.failed), (1, 0, 2), "{stats:?}");
}

/// #12313: an engulfing opening removes every plate and the cache preserves
/// that consumed-host result through the native pipeline's uncut fallback.
#[test]
fn a_successful_empty_cut_is_reused() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let model = model()
        .replace("((0.5,0.,-0.5))", "((0.,0.,-0.5))")
        .replace("(.AREA.,$,$,0.2,0.1)", "(.AREA.,$,$,4.,2.)");
    let _ = take_cut_cache_stats();
    let off = meshes(model.as_bytes(), false);
    let on = meshes(model.as_bytes(), true);
    let stats = take_cut_cache_stats();
    cut_cache_set_enabled_override(None);
    for id in PLATES {
        assert!(!off.contains_key(&id) && !on.contains_key(&id), "#{id}: consumed plates stay empty");
    }
    // Both native void gateways see the consumed result, and each serves two copies.
    assert_eq!((stats.groups, stats.computed, stats.served), (1, 2, 4), "{stats:?}");
}

/// #14192: three consumed plates whose mapped bodies each lose a cutter. The
/// representative's second attempt drops its repeated record, and that cut must
/// still count as lossy: served to the copies, it would hide their failures.
#[test]
fn a_consumed_plate_with_a_lost_cutter_is_not_shared() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let mut model = model()
        .replace("((0.5,0.,-0.5))", "((0.,0.,-0.5))")
        .replace("(.AREA.,$,$,0.2,0.1)", "(.AREA.,$,$,4.,2.)");
    let mut bodies = String::new();
    for base in [100, 200, 300] {
        use std::fmt::Write;
        let id = |offset: u32| base + offset;
        let solid = format!("'SweptSolid',(#{})", id(6));
        assert!(model.contains(&solid));
        model = model.replace(&solid, &format!("'MappedRepresentation',(#{})", id(20)));
        writeln!(
            bodies,
            "#{}=IFCMAPPEDITEM(#{},#{});
#{}=IFCREPRESENTATIONMAP(#4,#{});
#{}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,$,$);
#{}=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#{}));
#{}=IFCBOOLEANRESULT(.DIFFERENCE.,#{},#{});
#{}=IFCSECTIONEDSPINE(#{},(#{}),(#4));
#{}=IFCCOMPOSITECURVE((),$);",
            id(20),
            id(21),
            id(22),
            id(21),
            id(23),
            id(22),
            id(23),
            id(24),
            id(24),
            id(6),
            id(25),
            id(25),
            id(26),
            id(5),
            id(26),
        )
        .unwrap();
    }
    let model = model.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        &format!("{bodies}ENDSEC;\nEND-ISO-10303-21;"),
    );
    let lost_cutters = |cache| {
        cut_cache_set_enabled_override(Some(cache));
        let result = process(
            model.as_bytes(),
            &ProcessingRequest::full_pass().quality(TessellationQuality::Low),
            &mut (),
        );
        assert!(
            !result
                .meshes
                .iter()
                .any(|mesh| PLATES.contains(&mesh.express_id)),
            "the plates are consumed"
        );
        let diagnostics = result
            .stats
            .geometry_diagnostics
            .expect("the plates report failures");
        diagnostics
            .failures_by_reason
            .iter()
            .find(|r| r.reason == "UnsupportedOperand")
            .map_or(0, |r| r.count)
    };
    let _ = take_cut_cache_stats();
    let (off, on) = (lost_cutters(false), lost_cutters(true));
    let stats = take_cut_cache_stats();
    cut_cache_set_enabled_override(None);
    assert_eq!((off, on), (3, 3), "each plate reports its own lost cutter");
    assert_eq!((stats.groups, stats.served), (1, 0), "{stats:?}");
}

/// Three differently placed plates, each with the original through-hole and
/// a shallow cylindrical opening. The cylinder is below the low-quality
/// volume threshold even though its bounds intersect the host.
fn plates_with_small_opening(x: &str) -> String {
    use std::fmt::Write;
    let mut openings = String::new();
    for base in [100, 200, 300] {
        let id = |offset: u32| base + offset;
        writeln!(openings,
            "#{}=IFCCARTESIANPOINT(({x},0.,-0.02));
#{}=IFCAXIS2PLACEMENT3D(#{},$,$);
#{}=IFCLOCALPLACEMENT(#{},#{});
#{}=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.01);
#{}=IFCEXTRUDEDAREASOLID(#{},$,#{},0.1);
#{}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCOPENINGELEMENT('00000000000000000U{base:04}',$,'Small',$,$,#{},#{},$,.RECESS.);
#{}=IFCRELVOIDSELEMENT('00000000000000000V{base:04}',$,$,$,#{},#{});",
            id(20), id(21), id(20), id(22), id(4), id(21), id(23), id(24), id(23), id(7),
            id(25), id(24), id(26), id(25), id(27), id(22), id(26), id(28), id(10), id(27),
        ).unwrap();
    }
    model().replace("ENDSEC;\nEND-ISO-10303-21;", &format!("{openings}ENDSEC;\nEND-ISO-10303-21;"))
}

/// #12313: a skipped overlapping cutter is incomplete even if the other
/// opening succeeded. A cutter proven disjoint leaves a complete result.
#[test]
fn overlapping_volume_rejection_is_not_shared_but_a_disjoint_cutter_is() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let request = ProcessingRequest::full_pass().quality(TessellationQuality::Low);
    for (opening_x, disjoint) in [("-0.5", false), ("3.", true)] {
        let model = plates_with_small_opening(opening_x);
        let _ = take_cut_cache_stats();
        cut_cache_set_enabled_override(Some(false));
        let off = process(model.as_bytes(), &request, &mut ());
        cut_cache_set_enabled_override(Some(true));
        let on = process(model.as_bytes(), &request, &mut ());
        let stats = take_cut_cache_stats();
        cut_cache_set_enabled_override(None);

        assert_eq!(stats.groups, 1, "{stats:?}");
        let fresh = off.stats.geometry_diagnostics.as_ref().expect("fresh cuts report openings");
        let cached = on.stats.geometry_diagnostics.as_ref().expect("cache-on cuts report openings");
        assert_eq!((fresh.hosts_with_openings, fresh.classification.total), (3, 6));
        let plate_volume = |meshes: &[MeshData], id| {
            let mesh = meshes.iter().find(|mesh| mesh.express_id == id).expect("plate mesh");
            area_volume(std::slice::from_ref(mesh)).1
        };
        let representative_volume = plate_volume(&off.meshes, PLATES[0]);
        assert!((representative_volume - 0.116).abs() < 1e-5,
            "the representative was cut only by the large opening: {representative_volume}");
        if !disjoint {
            let tilted_copy_volume = plate_volume(&off.meshes, PLATES[2]);
            assert!(representative_volume - tilted_copy_volume > 1e-5,
                "the tilted copy independently cuts the small opening: {tilted_copy_volume}");
            assert_eq!(plate_volume(&on.meshes, PLATES[2]), tilted_copy_volume,
                "the tilted copy keeps its small cut with the cache enabled");
        }
        if disjoint {
            assert_eq!((stats.served, stats.failed), (2, 0), "{stats:?}");
            assert_eq!((cached.hosts_with_openings, cached.classification.total), (1, 2));
        } else {
            assert_eq!((cached.hosts_with_openings, cached.classification.total), (3, 6),
                "with cache enabled, every partial cut must record both openings");
            assert_eq!(
                serde_json::to_value(fresh).unwrap(),
                serde_json::to_value(cached).unwrap(),
            );
            assert_eq!((stats.served, stats.failed), (0, 2), "{stats:?}");
            assert_eq!(off.meshes.len(), on.meshes.len());
            for (fresh, cached) in off.meshes.iter().zip(&on.meshes) {
                assert_eq!(
                    (fresh.express_id, &fresh.positions, &fresh.normals, &fresh.indices, fresh.origin),
                    (cached.express_id, &cached.positions, &cached.normals, &cached.indices, cached.origin),
                );
            }
        }
    }
}

// #12313: grouped dispatch must not move a short chunk out of a terminal scope.
#[test]
fn a_short_cut_cache_chunk_stays_in_the_stopped_terminal_scope() {
    use ifc_lite_geometry::resource::{self, ProgramStop};

    let _guard = SWITCH.lock().unwrap_or_else(|error| error.into_inner());
    let pool = rayon::ThreadPoolBuilder::new().num_threads(4).build().unwrap();
    let input = model();
    assert!(input.len() < 48 * 1024);
    let live = pool.install(|| meshes(input.as_bytes(), true));
    assert!(PLATES.iter().all(|id| live.contains_key(id)));
    for _ in 0..32 {
        pool.install(|| {
            let scope = resource::with_terminal_scope(|| {
                resource::stop(ProgramStop::Cancelled);
                let stopped = meshes(input.as_bytes(), true);
                assert!(stopped.is_empty(), "a job escaped the stopped worker: {:?}", stopped.keys());
                Ok(())
            });
            assert!(matches!(scope, Err(ProgramStop::Cancelled)));
        });
    }
    cut_cache_set_enabled_override(None);
}

fn assert_same_bytes(id: u32, all: &[MeshData], some: &[MeshData]) {
    assert_eq!(all.len(), some.len(), "#{id}: mesh count");
    for (x, y) in all.iter().zip(some) {
        assert_eq!((&x.positions, &x.normals, &x.indices, x.origin, x.color),
            (&y.positions, &y.normals, &y.indices, y.origin, y.color), "#{id}: bytes");
    }
}

/// An excluded class is not meshed: its openings still cut the plates, whose
/// bytes stay, and excluding the plates computes no cut at all.
#[test]
fn an_excluded_class_is_not_meshed_and_its_openings_still_cut() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = model().into_bytes();
    let without = |class: &str| Some(ElementFilter::new(&[], None, &[class.to_string()]));
    let all = meshes(&bytes, true);
    assert!(PLATES.iter().all(|id| all.contains_key(&(id + 8))), "the unfiltered pass meshes the openings");

    let no_openings = meshes_with(&bytes, true, without("IfcOpeningElement"));
    assert_eq!(no_openings.keys().copied().collect::<Vec<_>>(), PLATES, "only the plates are meshed");
    for id in PLATES {
        assert_same_bytes(id, &all[&id], &no_openings[&id]);
    }

    let _ = take_cut_cache_stats();
    let no_plates = meshes_with(&bytes, true, without("IfcPlate"));
    let cuts = take_cut_cache_stats();
    cut_cache_set_enabled_override(None);
    assert_eq!(no_plates.keys().copied().collect::<Vec<_>>(), PLATES.map(|id| id + 8), "only the openings are meshed");
    assert_eq!((cuts.computed, cuts.served), (0, 0), "no excluded plate is cut: {cuts:?}");
}

/// Hiding the plate whose cut the other two reuse must not change them: it is
/// still cut, once. An excluded copy is neither moved nor cut.
#[test]
fn a_hidden_representative_is_cut_for_its_copies() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = model().into_bytes();
    let all = meshes(&bytes, true);
    let run = |hidden: &[u32]| {
        let _ = take_cut_cache_stats();
        let some = meshes_with(&bytes, true, Some(ElementFilter::new(hidden, None, &[])));
        (some, take_cut_cache_stats())
    };
    let (some, cuts) = run(&PLATES[..1]);
    assert_eq!(cuts.computed, 1, "the representative is cut for its copies: {cuts:?}");
    assert!(cuts.served >= 2, "both copies reuse it: {cuts:?}");
    for id in &PLATES[1..] {
        assert_same_bytes(*id, &all[id], &some[id]);
    }

    let (some, cuts) = run(&PLATES[1..]);
    cut_cache_set_enabled_override(None);
    assert_eq!((cuts.computed, cuts.served), (1, 0), "only the kept plate is cut: {cuts:?}");
    assert_same_bytes(PLATES[0], &all[&PLATES[0]], &some[&PLATES[0]]);
    assert!(PLATES[1..].iter().all(|id| !some.contains_key(id)), "a hidden copy is not meshed");
}

/// `isolated: Some(empty)` meshes nothing; it is not "no filter".
#[test]
fn an_empty_isolation_meshes_nothing() {
    let _switch = SWITCH.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = model().into_bytes();
    let none = meshes_with(&bytes, true, Some(ElementFilter::new(&[], Some(&[]), &[])));
    let isolated = meshes_with(&bytes, true, Some(ElementFilter::new(&[], Some(&[PLATES[1] + 8]), &[])));
    cut_cache_set_enabled_override(None);
    assert!(none.is_empty(), "{:?}", none.keys());
    assert_eq!(isolated.keys().copied().collect::<Vec<_>>(), [PLATES[1] + 8]);
}
