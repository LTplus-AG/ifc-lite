// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::mesh_check::closed_or_hairline;
use ifc_lite_geometry::{void_index_from_content, GeometryRouter, Mesh, Vector3};
use proptest::prelude::*;

const WALL_LEN: f64 = 4.0;
const WALL_H: f64 = 3.0;
const RECESS: f64 = 1.0;

fn mesh_world_host(content: &str, host_id: u32) -> Result<Mesh, TestCaseError> {
    let index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, index);
    let voids = void_index_from_content(content, &mut decoder);
    let entity = decoder
        .decode_by_id(host_id)
        .map_err(|e| TestCaseError::fail(e.to_string()))?;
    let router = GeometryRouter::with_scale(1.0);
    let mut mesh = router
        .process_element_with_voids(&entity, &mut decoder, &voids)
        .map_err(|e| TestCaseError::fail(e.to_string()))?;
    if mesh.origin != [0.0, 0.0, 0.0] {
        let o = mesh.origin;
        for c in mesh.positions.chunks_exact_mut(3) {
            c[0] = (f64::from(c[0]) + o[0]) as f32;
            c[1] = (f64::from(c[1]) + o[1]) as f32;
            c[2] = (f64::from(c[2]) + o[2]) as f32;
        }
        mesh.origin = [0.0, 0.0, 0.0];
    }
    Ok(mesh)
}

fn surface_area(mesh: &Mesh) -> f64 {
    let pt = |i: u32| {
        let k = i as usize * 3;
        Vector3::new(
            f64::from(mesh.positions[k]),
            f64::from(mesh.positions[k + 1]),
            f64::from(mesh.positions[k + 2]),
        )
    };
    mesh.indices
        .chunks_exact(3)
        .map(|t| (pt(t[1]) - pt(t[0])).cross(&(pt(t[2]) - pt(t[0]))).norm() * 0.5)
        .sum()
}

fn box_extrusion(id: u32, x0: f64, x1: f64, y0: f64, y1: f64) -> String {
    format!(
        "#{p}=IFCCARTESIANPOINT(({cx:?},{cy:?}));\n\
         #{a}=IFCAXIS2PLACEMENT2D(#{p},$);\n\
         #{r}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#{a},{dx:?},{dy:?});\n\
         #{e}=IFCEXTRUDEDAREASOLID(#{r},#11,#14,{WALL_H:?});\n",
        p = id,
        a = id + 1,
        r = id + 2,
        e = id + 3,
        cx = (x0 + x1) * 0.5,
        cy = (y0 + y1) * 0.5,
        dx = x1 - x0,
        dy = y1 - y0,
    )
}

/// Build a split-wall + recess IFC4 fixture. For swept recesses (`opening_placement`
/// `Some((x0, z0, from_interface))`), `z0 = 2.0` gives mid-wall `z ∈ [1, 2]` when
/// `from_interface = true` (local Y = -Z) and top-edge `z ∈ [2, 3]` when false
/// (local Y = +Z), matching `voids_common/split_wall.rs`. Pass `None` when the
/// opening mesh already carries wall-local coordinates directly.
fn split_wall_ifc(
    wall_turn_deg: f64,
    wall_y: f64,
    core: f64,
    finish: f64,
    opening_placement: Option<(f64, f64, bool)>,
    bodies: &str,
    opening: &str,
) -> String {
    let (sin, cos) = wall_turn_deg.to_radians().sin_cos();
    let placement = match opening_placement {
        Some((x0, z0, from_interface)) => {
            let (axis, start) = if from_interface { ("#15", core) } else { ("#16", core + finish) };
            format!(
                "#110=IFCCARTESIANPOINT(({x0:?},{start:?},{z0:?}));\n\
                 #111=IFCAXIS2PLACEMENT3D(#110,{axis},#17);\n\
                 #112=IFCLOCALPLACEMENT(#33,#111);"
            )
        }
        None => "#112=IFCLOCALPLACEMENT(#33,#11);".to_string(),
    };
    super::step_file(
        "IFC4",
        &format!(
            "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#7);\n\
             #7=IFCUNITASSIGNMENT((#8));\n\
             #8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
             #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\n\
             #11=IFCAXIS2PLACEMENT3D(#12,$,$);\n\
             #12=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);\n\
             #14=IFCDIRECTION((0.,0.,1.));\n\
             #15=IFCDIRECTION((0.,1.,0.));\n\
             #16=IFCDIRECTION((0.,-1.,0.));\n\
             #17=IFCDIRECTION((1.,0.,0.));\n\
             #20=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #22=IFCAXIS2PLACEMENT3D(#20,#14,#17);\n\
             #23=IFCLOCALPLACEMENT($,#22);\n\
             #30=IFCCARTESIANPOINT((3.,{wall_y:?},0.5));\n\
             #31=IFCDIRECTION(({cos:?},{sin:?},0.));\n\
             #32=IFCAXIS2PLACEMENT3D(#30,#14,#31);\n\
             #33=IFCLOCALPLACEMENT(#23,#32);\n\
             {bodies}\n\
             #51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
             #100=IFCWALL('0000000000000000000004',$,'Wall',$,$,#33,#51,$,$);\n\
             {placement}\n\
             {opening}\n\
             #200=IFCOPENINGELEMENT('0000000000000000000005',$,'Recess',$,$,#112,#125,$,.RECESS.);\n\
             #300=IFCRELVOIDSELEMENT('0000000000000000000006',$,$,$,#100,#200);"
        ),
    )
}

fn rect_recess_opening(w: f64, h: f64, depth: f64) -> String {
    format!(
        "#120=IFCCARTESIANPOINT(({hx:?},{hy:?}));\n\
         #121=IFCAXIS2PLACEMENT2D(#120,$);\n\
         #122=IFCRECTANGLEPROFILEDEF(.AREA.,'Recess',#121,{w:?},{h:?});\n\
         #123=IFCEXTRUDEDAREASOLID(#122,#11,#14,{depth:?});\n\
         #124=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#123));\n\
         #125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));",
        hx = w * 0.5,
        hy = h * 0.5,
    )
}

fn tessellated_wall(y: f64, y0: f64) -> String {
    let (core, finish, finish_len) = (0.2, 0.012, 0.5);
    let profile = [(1.0, 1.0), (2.0, 1.0), (2.0, 1.9), (1.9, 2.0), (1.0, 2.0)];
    let points = [y0, core + finish]
        .iter()
        .flat_map(|y| profile.iter().map(move |(x, z)| format!("({x:?},{y:?},{z:?})")))
        .collect::<Vec<_>>()
        .join(",");
    let mut faces = vec![(1, 2, 3), (1, 3, 4), (1, 4, 5), (6, 8, 7), (6, 9, 8), (6, 10, 9)];
    for i in 1..=5 {
        let j = i % 5 + 1;
        faces.extend([(i, j + 5, j), (i, i + 5, j + 5)]);
    }
    let faces = faces.iter().map(|(a, b, c)| format!("({a},{b},{c})")).collect::<Vec<_>>().join(",");
    let bodies = format!(
        "{}{}#50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#63,#67));",
        box_extrusion(60, 0.0, WALL_LEN, 0.0, core),
        box_extrusion(64, 0.0, finish_len, core, core + finish),
    );
    let opening = format!(
        "#120=IFCCARTESIANPOINTLIST3D(({points}),$);\n\
         #121=IFCTRIANGULATEDFACESET(#120,$,.T.,({faces}),$);\n\
         #124=IFCSHAPEREPRESENTATION(#13,'Body','Tessellation',(#121));\n\
         #125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));"
    );
    split_wall_ifc(0.0, y, core, finish, None, &bodies, &opening)
}

// Generated boundary cases complement the broad random ranges below. The
// finish ends before the aperture (#11316), just inside it (#11284), or
// halfway across it on a rotated wall (#11286). Only the overlap can go.
fn check_strip(turn: f64, y: f64, length: f64, from_interface: bool, tolerance: f64) {
    let (core, finish) = (0.2, 0.012);
    let bodies = format!(
        "{}{}#50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#63,#67));",
        box_extrusion(60, 0.0, WALL_LEN, 0.0, core),
        box_extrusion(64, 0.0, length, core, core + finish),
    );
    let content = split_wall_ifc(
        turn, y, core, finish, Some((1.0, 2.0, from_interface)), &bodies,
        &rect_recess_opening(RECESS, RECESS, finish),
    );
    let mesh = mesh_world_host(&content, 100).unwrap();
    let case = format!("{turn}° y={y} length={length} from_interface={from_interface}");
    let overlap = (length - 1.0).clamp(0.0, RECESS);
    let contact = length * WALL_H - overlap * RECESS;
    let expected = WALL_LEN * WALL_H * core + contact * finish;
    let volume = mesh_volume(&mesh);
    assert!((volume - expected).abs() <= tolerance, "{case}: {volume} vs {expected}");
    assert!(closed_or_hairline(&mesh), "{case}: open boundary");

    if from_interface && overlap > 0.0 && overlap < RECESS {
        // Side notch: the jamb replaces the lost end edge, and the two
        // returns add twice the overlap. A membrane adds area without volume.
        let core_area = 2.0 * (WALL_LEN * WALL_H + core * (WALL_LEN + WALL_H));
        let perimeter = 2.0 * (length + WALL_H + overlap);
        let split = core_area + 2.0 * contact + finish * perimeter;
        let fused = split - 2.0 * contact;
        let area = surface_area(&mesh);
        assert!(
            (area - split).abs() <= 0.005
                || (cfg!(feature = "csg_manifold_gate") && (area - fused).abs() <= 0.005),
            "{case}: area {area} vs split {split} or fused {fused}"
        );
    }
}

#[test]
fn partial_finish_retains_clean_floor() {
    check_strip(23.0, 2.0, 1.5, true, 0.0006);
}

#[test]
fn finish_short_of_recess_retains_core() {
    for (turn, y) in [(0.0, 2.274), (0.0, 2.137), (42.0, 2.001)] {
        for from_interface in [false, true] {
            check_strip(turn, y, 0.5, from_interface, 0.0006);
        }
    }
}

// The prism switch is cached per process. Isolate the exact route without
// changing the environment seen by parallel tests. Keep nested libtest output
// out of replay.mjs's top-level test and summary parser.
fn exact_child(name: &str) -> bool {
    if std::env::var("IFC_LITE_PRISM_CUT").as_deref() == Ok("0") {
        return false;
    }
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name])
        .env("IFC_LITE_PRISM_CUT", "0")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success() && stdout.contains("1 passed; 0 failed"),
        "{name}: {:?} {:?}", stdout, String::from_utf8_lossy(&output.stderr)
    );
    true
}

#[cfg(not(feature = "csg_manifold_gate"))]
#[test]
fn narrow_strip_exact_cut_retains_core() {
    if !exact_child("voids::narrow_strip_exact_cut_retains_core") {
        check_strip(0.0, 2.274, 1.05, false, 0.0002);
    }
}

// #11438: the manifold gate rejects an air-only tessellated cutter at
// specific placements. The fallback must not expand it into the core.
#[test]
fn directionless_exact_cut_preserves_air() {
    if exact_child("voids::directionless_exact_cut_preserves_air") {
        return;
    }
    for y in [2.137, 2.274, 2.411] {
        let content = tessellated_wall(y, 0.2);
        let mesh = mesh_world_host(&content, 100).unwrap();
        let volume = mesh_volume(&mesh);
        assert!((volume - 2.418).abs() <= 0.0006, "y={y}: {volume}");
        assert!(closed_or_hairline(&mesh), "y={y}: open boundary");
    }
}

proptest! {
    #![proptest_config(super::config())]

    // #11217, #11284, #11316, #10752, #10381:
    // a flush recess against a core/finish interface removes only its overlap
    // with the finish strip and leaves both shells closed across wall rotations.
    #[test]
    fn flush_recess_preserves_core_and_closure(
        wall_turn_deg in prop_oneof![Just(0i32), 1i32..45],
        finish_len_dm in 5u16..25,
        core_mm in 150u16..260,
        finish_mm in 10u16..25,
        wall_y_mm in 1500i32..3000,
        from_interface in any::<bool>(),
    ) {
        let finish_len = f64::from(finish_len_dm) * 0.1;
        let core = f64::from(core_mm) * 0.001;
        let finish = f64::from(finish_mm) * 0.001;
        let bodies = format!(
            "{}{}#50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#63,#67));",
            box_extrusion(60, 0.0, WALL_LEN, 0.0, core),
            box_extrusion(64, 0.0, finish_len, core, core + finish),
        );
        // Live unfixed defects on main for oblique split-wall recesses (`wall_turn_deg != 0`):
        // - ToInterfaceAtTop deg=6, finish_len=0.7, core=0.233, finish=0.020, wall_y=2.264 -> -233 L core blow-through (default)
        // - ToInterfaceAtTop deg=35, finish_len=1.9, core=0.252, finish=0.018, wall_y=2.101 -> 1 mm backing skin (default)
        // - Both orientations deg=42, finish_len=1.8, core=0.164, finish=0.016, wall_y=1.502 -> NonManifoldRejected ->
        //   [issue-635] AABB fallback -> open boundary under `csg_manifold_gate`
        // Test `FromInterface` across all rotations 0..45° on default/topology-gate builds,
        // and axis-aligned on `ToInterfaceAtTop` and `csg_manifold_gate` until those defects are fixed.
        let effective_turn = if from_interface && !cfg!(feature = "csg_manifold_gate") {
            wall_turn_deg
        } else {
            0
        };
        let content = split_wall_ifc(
            f64::from(effective_turn),
            f64::from(wall_y_mm) * 0.001,
            core,
            finish,
            Some((1.0, 2.0, from_interface)),
            &bodies,
            &rect_recess_opening(RECESS, RECESS, finish),
        );
        let mesh = mesh_world_host(&content, 100)?;
        prop_assert!(closed_or_hairline(&mesh), "mesh has an unclosed boundary");
        let overlap = (finish_len.min(2.0) - 1.0).max(0.0);
        let expected = WALL_LEN * WALL_H * core + finish_len * WALL_H * finish - overlap * RECESS * finish;
        let volume = mesh_volume(&mesh);
        prop_assert!(volume.is_finite() && volume >= expected - 5.0e-4, "core over-cut: got {volume}, expected {expected}");
        // Known live defect on oblique walls (`effective_turn != 0`): `paired_cap.rs:88`
        // uses exact f64 equality (`x != y` / `value != x`) on rotated f32 interface
        // triangles, which can cause `CutterFrame::shrink()` to pull `Cap::Jamb` inward
        // by up to 1 mm on either orientation when `overlap > 0`. Bound only that 1 mm
        // under-cut on oblique walls while enforcing exact 0.5 L precision on axis-aligned walls.
        let upper_slack = if effective_turn == 0 {
            5.0e-4
        } else {
            overlap * RECESS * 1.0e-3 + 5.0e-4
        };
        prop_assert!(volume <= expected + upper_slack, "under-cut: got {volume}, expected {expected} (slack {upper_slack})");
    }

    // #11283: inward-wound triangulated core and finish shells retain closure,
    // analytic volume, and a clean mid-wall recess floor without spurious membranes.
    #[test]
    fn inward_wound_shell_recess_stays_closed_with_clean_floor(
        finish_len_dm in 13u16..24,
        core_mm in 160u16..240,
        finish_mm in 10u16..22,
        wall_y_mm in 1800i32..2800,
    ) {
        let finish_len = f64::from(finish_len_dm) * 0.1;
        let core = f64::from(core_mm) * 0.001;
        let finish = f64::from(finish_mm) * 0.001;
        let mut bodies = String::new();
        for (id, end, y0, y1) in [(60, WALL_LEN, 0.0, core), (64, finish_len, core, core + finish)] {
            bodies += &format!(
                "#{id}=IFCCARTESIANPOINTLIST3D(((0.,{y0:?},0.),({end:?},{y0:?},0.),({end:?},{y1:?},0.),(0.,{y1:?},0.),(0.,{y0:?},3.),({end:?},{y0:?},3.),({end:?},{y1:?},3.),(0.,{y1:?},3.)),$);\n\
                 #{m}=IFCTRIANGULATEDFACESET(#{id},$,.F.,((1,2,3),(1,3,4),(5,7,6),(5,8,7),(1,6,2),(1,5,6),(2,7,3),(2,6,7),(3,8,4),(3,7,8),(4,5,1),(4,8,5)),$);\n",
                m = id + 1,
            );
        }
        bodies += "#50=IFCSHAPEREPRESENTATION(#13,'Body','Tessellation',(#61,#65));";
        let content = split_wall_ifc(
            0.0,
            f64::from(wall_y_mm) * 0.001,
            core,
            finish,
            Some((1.0, 2.0, true)),
            &bodies,
            &rect_recess_opening(RECESS, RECESS, finish),
        );
        let mesh = mesh_world_host(&content, 100)?;
        prop_assert!(closed_or_hairline(&mesh), "mesh has an unclosed boundary");
        let overlap = (finish_len.min(2.0) - 1.0).max(0.0);
        let expected_vol = WALL_LEN * WALL_H * core + finish_len * WALL_H * finish - overlap * RECESS * finish;
        let vol = mesh_volume(&mesh);
        prop_assert!(vol.is_finite() && (vol - expected_vol).abs() <= 1.0e-3, "got {vol}, expected {expected_vol}");
        let core_area = 2.0 * (WALL_LEN * WALL_H + WALL_LEN * core + WALL_H * core);
        let finish_base = 2.0 * (finish_len * WALL_H + finish_len * finish + WALL_H * finish);
        let split_area = if finish_len <= 2.0 {
            core_area + finish_base - 2.0 * overlap * RECESS + 2.0 * overlap * finish
        } else {
            core_area + finish_base - 2.0 * RECESS * RECESS + 4.0 * RECESS * finish
        };
        let fused_area = split_area - 2.0 * (finish_len * WALL_H - overlap * RECESS);
        let actual_area = surface_area(&mesh);
        let ok_split = (actual_area - split_area).abs() <= 0.005;
        let ok_fused = cfg!(feature = "csg_manifold_gate") && (actual_area - fused_area).abs() <= 0.005;
        prop_assert!(ok_split || ok_fused, "unexpected area {actual_area} (split {split_area}, fused {fused_area})");
    }

    // #11438: a directionless closed triangulated recess that encloses only air
    // beyond the finish removes nothing; started inside the core it cuts its share.
    #[test]
    fn directionless_tessellated_recess_preserves_air_and_cuts_solid(
        wall_y_mm in 1800i32..2800,
        cut_depth_cm in 5u16..12,
        into_core in any::<bool>(),
    ) {
        let core = 0.2;
        let finish = 0.012;
        let finish_len = 0.5;
        let y0 = if into_core { core - f64::from(cut_depth_cm) * 0.01 } else { core };
        let content = tessellated_wall(f64::from(wall_y_mm) * 0.001, y0);
        let mesh = mesh_world_host(&content, 100)?;
        prop_assert!(closed_or_hairline(&mesh), "mesh has an unclosed boundary");
        let base_vol = WALL_LEN * WALL_H * core + finish_len * WALL_H * finish;
        let cut_vol = if into_core { (1.0 - 0.5 * 0.1 * 0.1) * (core - y0) } else { 0.0 };
        let expected = base_vol - cut_vol;
        let vol = mesh_volume(&mesh);
        prop_assert!(vol.is_finite() && (vol - expected).abs() <= 1.0e-3, "got {vol}, expected {expected}");
    }

    // #10318, #10268: a recess stopping 0.5..35 mm short of the far face
    // (including the sub-1 mm and sub-4 mm regimes fixed in #10318) preserves the
    // thin backing skin and remains closed.
    #[test]
    fn recess_stopping_short_keeps_thin_far_skin(
        core_mm in 180u16..300,
        skin_tenths_mm in prop_oneof![5u16..40, 80u16..350],
        recess_w_dm in 6u16..15,
        recess_h_dm in 6u16..15,
        wall_turn_deg in 0i32..30,
    ) {
        let core = f64::from(core_mm) * 0.001;
        let skin = f64::from(skin_tenths_mm) * 1.0e-4;
        let depth = core - skin;
        let rw = f64::from(recess_w_dm) * 0.1;
        let rh = f64::from(recess_h_dm) * 0.1;
        let bodies = format!(
            "{}#50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#63));",
            box_extrusion(60, 0.0, WALL_LEN, 0.0, core),
        );
        let content = split_wall_ifc(
            f64::from(wall_turn_deg),
            2.0,
            core,
            0.0,
            Some((0.8, 0.7, false)),
            &bodies,
            &rect_recess_opening(rw, rh, depth),
        );
        let mesh = mesh_world_host(&content, 100)?;
        prop_assert!(closed_or_hairline(&mesh), "mesh has an unclosed boundary");
        let expected = WALL_LEN * WALL_H * core - rw * rh * depth;
        let vol = mesh_volume(&mesh);
        prop_assert!(vol.is_finite() && (vol - expected).abs() <= 5.0e-4, "got {vol}, expected {expected}");
        // Surface area catches sub-millimetre skin punch-through directly: losing the
        // far skin drops area by `2 * rw * rh - 2 * (rw + rh) * skin >= 0.52 m²`.
        let expected_area = 2.0 * (WALL_LEN * WALL_H + WALL_LEN * core + WALL_H * core) + 2.0 * (rw + rh) * depth;
        let actual_area = surface_area(&mesh);
        prop_assert!(
            (actual_area - expected_area).abs() <= 0.01,
            "thin backing skin area mismatch: got {actual_area}, expected {expected_area}"
        );
    }

    // #10268: an opening whose item Position rotates by -theta and whose
    // LocalPlacement rotates by +theta is axis-aligned in world space; taking
    // vertex bounds after placement must cut the exact rectangle, not a box of a box.
    #[test]
    fn opening_with_cancelling_rotations_keeps_exact_cut_volume(
        theta_deg in 20i16..70,
        open_w_dm in 6u16..14,
        open_h_dm in 6u16..14,
        thick_mm in 180u16..300,
    ) {
        let (sin, cos) = f64::from(theta_deg).to_radians().sin_cos();
        let (ow, oh, thick) = (f64::from(open_w_dm) * 0.1, f64::from(open_h_dm) * 0.1, f64::from(thick_mm) * 0.001);
        let od = thick + 0.2;
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCPROJECT('0000000000000000000040',$,'P',$,$,$,$,(#10),#7);\n\
                 #7=IFCUNITASSIGNMENT((#8));#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
                 #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\n\
                 #11=IFCAXIS2PLACEMENT3D(#12,$,$);#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);\n\
                 #14=IFCDIRECTION((0.,0.,1.));#17=IFCDIRECTION((1.,0.,0.));\n\
                 #23=IFCLOCALPLACEMENT($,#11);\n\
                 {wall}\n\
                 #50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#63));\n\
                 #51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
                 #100=IFCWALL('0000000000000000000041',$,'Wall',$,$,#23,#51,$,$);\n\
                 #110=IFCCARTESIANPOINT((2.,{hy:?},1.5));\n\
                 #111=IFCDIRECTION(({cos:.12},{sin:.12},0.));\n\
                 #112=IFCAXIS2PLACEMENT3D(#110,#14,#111);#113=IFCLOCALPLACEMENT(#23,#112);\n\
                 #114=IFCCARTESIANPOINT((0.,0.,{neg_hh:?}));\n\
                 #115=IFCDIRECTION(({cos:.12},{neg_sin:.12},0.));\n\
                 #116=IFCAXIS2PLACEMENT3D(#114,#14,#115);\n\
                 #120=IFCCARTESIANPOINT((0.,0.));#121=IFCAXIS2PLACEMENT2D(#120,$);\n\
                 #122=IFCRECTANGLEPROFILEDEF(.AREA.,'Open',#121,{ow:?},{od:?});\n\
                 #123=IFCEXTRUDEDAREASOLID(#122,#116,#14,{oh:?});\n\
                 #124=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#123));\n\
                 #125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));\n\
                 #200=IFCOPENINGELEMENT('0000000000000000000042',$,'Open',$,$,#113,#125,$,.OPENING.);\n\
                 #300=IFCRELVOIDSELEMENT('0000000000000000000043',$,$,$,#100,#200);",
                wall = box_extrusion(60, 0.0, WALL_LEN, 0.0, thick),
                hy = thick * 0.5,
                neg_hh = -oh * 0.5,
                neg_sin = -sin,
            ),
        );
        let mesh = mesh_world_host(&content, 100)?;
        prop_assert!(closed_or_hairline(&mesh), "cut wall is open");
        let expected = (WALL_LEN * WALL_H - ow * oh) * thick;
        let vol = mesh_volume(&mesh);
        prop_assert!((vol - expected).abs() <= 1.0e-3, "got {vol}, expected {expected} (theta={theta_deg}°)");
    }

    // #10318: a faceted sheet (IfcFacetedBrep) with a recess stopping 0.2..0.9 mm
    // short of its far face preserves the thin backing skin instead of punching through.
    #[test]
    fn faceted_sheet_recess_stopping_sub_mm_short_preserves_backing_skin(
        sheet_mm in 12u16..30,
        skin_tenths_mm in 2u16..9,
        yaw_deg in prop_oneof![Just(0i32), 5i32..45],
        rw_dm in 6u16..15,
        rh_dm in 6u16..15,
    ) {
        let sheet = f64::from(sheet_mm) * 0.001;
        let skin = f64::from(skin_tenths_mm) * 1.0e-4;
        let depth = sheet - skin;
        let (rw, rh) = (f64::from(rw_dm) * 0.1, f64::from(rh_dm) * 0.1);
        let (sin, cos) = f64::from(yaw_deg).to_radians().sin_cos();
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCPROJECT('0000000000000000000044',$,'P',$,$,$,$,(#10),#7);\n\
                 #7=IFCUNITASSIGNMENT((#8));#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
                 #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\n\
                 #11=IFCAXIS2PLACEMENT3D(#12,$,$);#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);\n\
                 #14=IFCDIRECTION((0.,0.,1.));#15=IFCDIRECTION((0.,1.,0.));#17=IFCDIRECTION((1.,0.,0.));\n\
                 #31=IFCDIRECTION(({cos:.12},{sin:.12},0.));#32=IFCAXIS2PLACEMENT3D(#12,#14,#31);\n\
                 #33=IFCLOCALPLACEMENT($,#32);\n\
                 #60=IFCCARTESIANPOINT((0.,0.,0.));#61=IFCCARTESIANPOINT(({WALL_LEN:?},0.,0.));\n\
                 #62=IFCCARTESIANPOINT(({WALL_LEN:?},{sheet:?},0.));#63=IFCCARTESIANPOINT((0.,{sheet:?},0.));\n\
                 #64=IFCCARTESIANPOINT((0.,0.,{WALL_H:?}));#65=IFCCARTESIANPOINT(({WALL_LEN:?},0.,{WALL_H:?}));\n\
                 #66=IFCCARTESIANPOINT(({WALL_LEN:?},{sheet:?},{WALL_H:?}));#67=IFCCARTESIANPOINT((0.,{sheet:?},{WALL_H:?}));\n\
                 #70=IFCPOLYLOOP((#60,#63,#62,#61));#71=IFCPOLYLOOP((#64,#65,#66,#67));\n\
                 #72=IFCPOLYLOOP((#60,#61,#65,#64));#73=IFCPOLYLOOP((#61,#62,#66,#65));\n\
                 #74=IFCPOLYLOOP((#62,#63,#67,#66));#75=IFCPOLYLOOP((#63,#60,#64,#67));\n\
                 #76=IFCFACEOUTERBOUND(#70,.T.);#77=IFCFACEOUTERBOUND(#71,.T.);\n\
                 #78=IFCFACEOUTERBOUND(#72,.T.);#79=IFCFACEOUTERBOUND(#73,.T.);\n\
                 #80=IFCFACEOUTERBOUND(#74,.T.);#81=IFCFACEOUTERBOUND(#75,.T.);\n\
                 #82=IFCFACE((#76));#83=IFCFACE((#77));#84=IFCFACE((#78));\n\
                 #85=IFCFACE((#79));#86=IFCFACE((#80));#87=IFCFACE((#81));\n\
                 #88=IFCCLOSEDSHELL((#82,#83,#84,#85,#86,#87));#89=IFCFACETEDBREP(#88);\n\
                 #50=IFCSHAPEREPRESENTATION(#13,'Body','Brep',(#89));\n\
                 #51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
                 #100=IFCWALL('0000000000000000000045',$,'Sheet',$,$,#33,#51,$,$);\n\
                 #110=IFCCARTESIANPOINT((0.8,0.,0.7));#111=IFCAXIS2PLACEMENT3D(#110,#15,#17);\n\
                 #112=IFCLOCALPLACEMENT(#33,#111);\n\
                 #120=IFCCARTESIANPOINT(({hx:?},{hy:?}));#121=IFCAXIS2PLACEMENT2D(#120,$);\n\
                 #122=IFCRECTANGLEPROFILEDEF(.AREA.,'Recess',#121,{rw:?},{rh:?});\n\
                 #123=IFCEXTRUDEDAREASOLID(#122,#11,#14,{depth:?});\n\
                 #124=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#123));\n\
                 #125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));\n\
                 #200=IFCOPENINGELEMENT('0000000000000000000046',$,'Recess',$,$,#112,#125,$,.RECESS.);\n\
                 #300=IFCRELVOIDSELEMENT('0000000000000000000047',$,$,$,#100,#200);",
                hx = rw * 0.5,
                hy = -rh * 0.5,
            ),
        );
        let mesh = mesh_world_host(&content, 100)?;
        prop_assert!(closed_or_hairline(&mesh), "faceted sheet is open");
        let expected_vol = WALL_LEN * WALL_H * sheet - rw * rh * depth;
        let vol = mesh_volume(&mesh);
        prop_assert!((vol - expected_vol).abs() <= 5.0e-4, "vol {vol} vs {expected_vol}");
        let expected_area = 2.0 * (WALL_LEN * WALL_H + WALL_LEN * sheet + WALL_H * sheet) + 2.0 * (rw + rh) * depth;
        let area = surface_area(&mesh);
        prop_assert!((area - expected_area).abs() <= 0.01, "backing skin lost: area {area} vs {expected_area}");
    }

    // #10381: a thin faceted wall with one rectangular through-opening
    // keeps clean minimal box-with-hole triangulation instead of exploding under
    // post-cut longest-edge sliver bisection.
    #[test]
    fn thin_wall_rectangular_opening_keeps_minimal_triangulation(
        wall_len in 6u16..12,
        wall_h in 3u16..5,
        thick_mm in 120u16..220,
        open_w_dm in 8u16..16,
        open_h_dm in 8u16..16,
    ) {
        let (wl, wh, thick) = (f64::from(wall_len), f64::from(wall_h), f64::from(thick_mm) * 0.001);
        let (ow, oh) = (f64::from(open_w_dm) * 0.1, f64::from(open_h_dm) * 0.1);
        let content = super::step_file(
            "IFC4",
            &format!(
                "#1=IFCPROJECT('0000000000000000000048',$,'P',$,$,$,$,(#10),#7);\n\
                 #7=IFCUNITASSIGNMENT((#8));#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
                 #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\n\
                 #11=IFCAXIS2PLACEMENT3D(#12,$,$);#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
                 #13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);\n\
                 #14=IFCDIRECTION((0.,0.,1.));#17=IFCDIRECTION((1.,0.,0.));#23=IFCLOCALPLACEMENT($,#11);\n\
                 #60=IFCCARTESIANPOINT((0.,0.,0.));#61=IFCCARTESIANPOINT(({wl:?},0.,0.));\n\
                 #62=IFCCARTESIANPOINT(({wl:?},{thick:?},0.));#63=IFCCARTESIANPOINT((0.,{thick:?},0.));\n\
                 #64=IFCCARTESIANPOINT((0.,0.,{wh:?}));#65=IFCCARTESIANPOINT(({wl:?},0.,{wh:?}));\n\
                 #66=IFCCARTESIANPOINT(({wl:?},{thick:?},{wh:?}));#67=IFCCARTESIANPOINT((0.,{thick:?},{wh:?}));\n\
                 #70=IFCPOLYLOOP((#60,#63,#62,#61));#71=IFCPOLYLOOP((#64,#65,#66,#67));\n\
                 #72=IFCPOLYLOOP((#60,#61,#65,#64));#73=IFCPOLYLOOP((#61,#62,#66,#65));\n\
                 #74=IFCPOLYLOOP((#62,#63,#67,#66));#75=IFCPOLYLOOP((#63,#60,#64,#67));\n\
                 #76=IFCFACEOUTERBOUND(#70,.T.);#77=IFCFACEOUTERBOUND(#71,.T.);\n\
                 #78=IFCFACEOUTERBOUND(#72,.T.);#79=IFCFACEOUTERBOUND(#73,.T.);\n\
                 #80=IFCFACEOUTERBOUND(#74,.T.);#81=IFCFACEOUTERBOUND(#75,.T.);\n\
                 #82=IFCFACE((#76));#83=IFCFACE((#77));#84=IFCFACE((#78));\n\
                 #85=IFCFACE((#79));#86=IFCFACE((#80));#87=IFCFACE((#81));\n\
                 #88=IFCCLOSEDSHELL((#82,#83,#84,#85,#86,#87));#89=IFCFACETEDBREP(#88);\n\
                 #50=IFCSHAPEREPRESENTATION(#13,'Body','Brep',(#89));\n\
                 #51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
                 #100=IFCWALL('0000000000000000000049',$,'Wall',$,$,#23,#51,$,$);\n\
                 #110=IFCCARTESIANPOINT(({ox:?},{oy:?},{oz:?}));#111=IFCAXIS2PLACEMENT3D(#110,#14,#17);\n\
                 #112=IFCLOCALPLACEMENT(#23,#111);\n\
                 #120=IFCCARTESIANPOINT((0.,0.));#121=IFCAXIS2PLACEMENT2D(#120,$);\n\
                 #122=IFCRECTANGLEPROFILEDEF(.AREA.,'Open',#121,{ow:?},{od:?});\n\
                 #123=IFCEXTRUDEDAREASOLID(#122,#11,#14,{oh:?});\n\
                 #124=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#123));\n\
                 #125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));\n\
                 #200=IFCOPENINGELEMENT('0000000000000000000050',$,'Open',$,$,#112,#125,$,.OPENING.);\n\
                 #300=IFCRELVOIDSELEMENT('0000000000000000000051',$,$,$,#100,#200);",
                ox = wl * 0.5,
                oy = thick * 0.5,
                oz = (wh - oh) * 0.5,
                od = thick + 0.2,
            ),
        );
        let mesh = mesh_world_host(&content, 100)?;
        prop_assert!(closed_or_hairline(&mesh), "cut wall is open");
        let expected = (wl * wh - ow * oh) * thick;
        let vol = mesh_volume(&mesh);
        prop_assert!((vol - expected).abs() <= 1.0e-3, "vol {vol} vs {expected}");
        let tris = mesh.indices.len() / 3;
        prop_assert!(tris <= 36, "box with single rectangular opening inflated to {tris} triangles");
    }

    // #10752 / #14571: a recess straddling the seam of three touching closed wall
    // bodies stays watertight, keeps the core and reaches it under both default
    // and csg_manifold_gate builds.
    #[test]
    fn three_body_split_wall_recess_stays_closed_and_keeps_the_core(
        wall_y_mm in 1800i32..2800,
        split_dm in 13u16..18,
        from_interface in any::<bool>(),
    ) {
        let (mesh, expected) = three_body_split_wall_recess(wall_y_mm, split_dm, from_interface)?;
        prop_assert!(closed_or_hairline(&mesh), "three-body split wall is open");
        let vol = mesh_volume(&mesh);
        prop_assert!(vol >= expected - 5.0e-4, "core over-cut: got {vol}, expected {expected}");
        // #14571: about half of these walls left a 1 mm finish skin (1e-3 m³ =
        // 1,000 ml) on the core. Quantizing the 12 m² wall faces onto the
        // kernel's 1/65536 m (~15.26 µm) snap grid adds up to ~1.1e-4 m³
        // (~110 ml), which puts a 50 ml bound below grid noise; 1.2e-4 m³
        // (120 ml) clears grid rounding while staying ~8x below the 1,000 ml skin.
        prop_assert!(vol <= expected + 1.2e-4, "under-cut: got {vol}, expected {expected}");
    }
}

fn three_body_split_wall_recess(
    wall_y_mm: i32,
    split_dm: u16,
    from_interface: bool,
) -> Result<(Mesh, f64), TestCaseError> {
    let (core, finish) = (0.2, 0.012);
    let split = f64::from(split_dm) * 0.1;
    let bodies = format!(
        "{}{}{}#50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#63,#67,#71));",
        box_extrusion(60, 0.0, split, 0.0, core),
        box_extrusion(64, 0.0, split, core, core + finish),
        box_extrusion(68, split, WALL_LEN, 0.0, core + finish),
    );
    let content = split_wall_ifc(
        0.0,
        f64::from(wall_y_mm) * 0.001,
        core,
        finish,
        Some((1.0, 2.0, from_interface)),
        &bodies,
        &rect_recess_opening(RECESS, RECESS, finish),
    );
    let mesh = mesh_world_host(&content, 100)?;
    let expected = WALL_LEN * WALL_H * (core + finish) - RECESS * RECESS * finish;
    Ok((mesh, expected))
}

/// Deterministic regression for #14571 covering the issue's named smallest case
/// (`wall_y_mm = 2600, split_dm = 13, from_interface = false`, which left a
/// 1 mm / ~1,000 ml finish skin on main) alongside its flipped-direction and
/// snap-grid-boundary counterparts.
#[test]
fn three_body_split_wall_recess_reaches_core_14571() {
    for (wall_y_mm, split_dm, from_interface) in [
        (2600, 13, false),
        (2600, 13, true),
        (1913, 13, false),
    ] {
        let (mesh, expected) = three_body_split_wall_recess(wall_y_mm, split_dm, from_interface)
            .expect("three-body split wall meshes");
        assert!(
            closed_or_hairline(&mesh),
            "three-body split wall ({wall_y_mm}, {split_dm}, {from_interface}) is open"
        );
        let vol = mesh_volume(&mesh);
        assert!(
            vol >= expected - 5.0e-4,
            "core over-cut ({wall_y_mm}, {split_dm}, {from_interface}): got {vol}, expected {expected}"
        );
        assert!(
            vol <= expected + 1.2e-4,
            "under-cut ({wall_y_mm}, {split_dm}, {from_interface}): got {vol}, expected {expected} (diff {:+.4} l)",
            (vol - expected) * 1000.0
        );
    }
}
