// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14843: a rectangular recess extruded across an extruded rectangular wall
//! must keep its modelled floor depth instead of picking up the 0.1 mm face
//! clearance margin, while stacked boxes forming one opening still leave no
//! thin wall layer between them.

mod voids_common;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::strictly_paired_at;
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::mesh::signed_volume;
use voids_common::production::{build_void_index_like_production, fold_origin};

const WALL_ID: u32 = 100;
const WALL_LEN: f64 = 1.5;
const WALL_THICK: f64 = 0.2;
const WALL_HEIGHT: f64 = 1.5;
const WALL_VOL: f64 = WALL_LEN * WALL_THICK * WALL_HEIGHT;

/// Volume budget (m³): covers snapping the 0.2 m wall to the 1/65,536 m grid
/// (~0.025 l) while rejecting the 0.1 mm over-cut (-0.073 l and -0.082 l).
const VOLUME_TOL_M3: f64 = 3.5e-5;

/// Floor-position budget (m): covers one 1/65,536 m grid step (~15.3 µm)
/// while rejecting the 0.1 mm floor shift.
const FLOOR_TOL_M: f64 = 2.0e-5;

/// `[x0, x1, y0, y1, z0, z1]` in wall-local metres, with `+Y` or `-Y` sweep.
#[derive(Clone, Copy)]
struct SolidBox {
    bounds: [f64; 6],
    sweep_pos_y: bool,
}

impl SolidBox {
    fn pos_y(x0: f64, x1: f64, y0: f64, y1: f64, z0: f64, z1: f64) -> Self {
        Self { bounds: [x0, x1, y0, y1, z0, z1], sweep_pos_y: true }
    }

    fn neg_y(x0: f64, x1: f64, y0: f64, y1: f64, z0: f64, z1: f64) -> Self {
        Self { bounds: [x0, x1, y0, y1, z0, z1], sweep_pos_y: false }
    }
}

/// Extruded 1.5 x 0.2 x 1.5 m wall (extruded upwards along +Z), optionally
/// turned in plan by `degrees`, voided by `openings` (each slice is one
/// `IfcOpeningElement` whose Body contains one or more extruded boxes).
fn model(degrees: f64, openings: &[&[SolidBox]]) -> String {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let mut text = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0RecessDepth0000000001',$,'P',$,$,$,$,(#19),#7);\n\
         #7=IFCUNITASSIGNMENT((#8));\n#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #10=IFCCARTESIANPOINT((0.,0.,0.));\n#11=IFCDIRECTION((0.,0.,1.));\n\
         #12=IFCDIRECTION(({cos:?},{sin:?},0.));\n\
         #13=IFCAXIS2PLACEMENT3D(#10,#11,#12);\n\
         #15=IFCAXIS2PLACEMENT3D(#10,$,$);\n\
         #16=IFCDIRECTION((0.,1.,0.));\n#17=IFCDIRECTION((1.,0.,0.));\n\
         #18=IFCDIRECTION((0.,-1.,0.));\n\
         #19=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#15,$);\n\
         #14=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#19,$,.MODEL_VIEW.,$);\n\
         #23=IFCLOCALPLACEMENT($,#13);\n\
         #60=IFCCARTESIANPOINT((0.75,0.1));\n#61=IFCAXIS2PLACEMENT2D(#60,$);\n\
         #62=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,1.5,0.2);\n\
         #63=IFCEXTRUDEDAREASOLID(#62,#15,#11,1.5);\n\
         #50=IFCSHAPEREPRESENTATION(#14,'Body','SweptSolid',(#63));\n\
         #51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
         #100=IFCWALL('0RecessDepth0000000002',$,'Wall',$,$,#23,#51,$,$);\n"
    );
    for (g, solids) in openings.iter().enumerate() {
        let base = 1000 + g as u32 * 100;
        let mut solid_refs = Vec::with_capacity(solids.len());
        for (s, solid) in solids.iter().enumerate() {
            let sid = base + 10 + s as u32 * 10;
            let [x0, x1, y0, y1, z0, z1] = solid.bounds;
            let (cx, cz, w, h, depth) =
                ((x0 + x1) * 0.5, (z0 + z1) * 0.5, x1 - x0, z1 - z0, y1 - y0);
            let (py, y_start, axis) = if solid.sweep_pos_y {
                (-cz, y0, "#16")
            } else {
                (cz, y1, "#18")
            };
            text += &format!(
                "#{sid}=IFCCARTESIANPOINT(({cx:?},{py:?}));\n\
                 #{a}=IFCAXIS2PLACEMENT2D(#{sid},$);\n\
                 #{r}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#{a},{w:?},{h:?});\n\
                 #{o}=IFCCARTESIANPOINT((0.,{y_start:?},0.));\n\
                 #{f}=IFCAXIS2PLACEMENT3D(#{o},{axis},#17);\n\
                 #{e}=IFCEXTRUDEDAREASOLID(#{r},#{f},#11,{depth:?});\n",
                a = sid + 1,
                r = sid + 2,
                o = sid + 3,
                f = sid + 4,
                e = sid + 5,
            );
            solid_refs.push(format!("#{}", sid + 5));
        }
        let items = solid_refs.join(",");
        text += &format!(
            "#{base}=IFCSHAPEREPRESENTATION(#14,'Body','SweptSolid',({items}));\n\
             #{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{base}));\n\
             #{place}=IFCLOCALPLACEMENT(#23,#15);\n\
             #{op}=IFCOPENINGELEMENT('0RecessDepthOp{base:08}',$,'Recess',$,$,#{place},#{shape},$,.RECESS.);\n\
             #{rel}=IFCRELVOIDSELEMENT('0RecessDepthRl{base:08}',$,$,$,#{WALL_ID},#{op});\n",
            shape = base + 1,
            place = base + 2,
            op = base + 3,
            rel = base + 4,
        );
    }
    text + "ENDSEC;\nEND-ISO-10303-21;\n"
}

fn cut(content: &str, local_frame: bool) -> Mesh {
    let voids = build_void_index_like_production(content);
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let wall = decoder.decode_by_id(WALL_ID).expect("decode wall");
    let router = GeometryRouter::with_scale_and_local_frame(1.0, local_frame);
    let mut mesh = router
        .process_element_with_voids(&wall, &mut decoder, &voids)
        .expect("cut wall");
    fold_origin(&mut mesh);
    mesh
}

/// Wall-local Y coordinates where a ray at `(px, pz)` pierces `mesh`.
fn ray_hits_y(mesh: &Mesh, degrees: f64, px: f64, pz: f64) -> Vec<f64> {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let local = |idx: u32| {
        let i = idx as usize * 3;
        let wx = f64::from(mesh.positions[i]);
        let wy = f64::from(mesh.positions[i + 1]);
        let wz = f64::from(mesh.positions[i + 2]);
        [wx * cos + wy * sin, -wx * sin + wy * cos, wz]
    };
    let mut hits = Vec::new();
    for tri in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [local(tri[0]), local(tri[1]), local(tri[2])];
        let side = |p: [f64; 3], q: [f64; 3]| (q[0] - p[0]) * (pz - p[2]) - (q[2] - p[2]) * (px - p[0]);
        let [u, v, w] = [side(b, c), side(c, a), side(a, b)];
        if (u > 0.0 && v > 0.0 && w > 0.0) || (u < 0.0 && v < 0.0 && w < 0.0) {
            hits.push((u * a[1] + v * b[1] + w * c[1]) / (u + v + w));
        }
    }
    hits.sort_by(f64::total_cmp);
    hits
}

/// #14843: a 12 mm and a 50 mm recess in a 1.5 x 0.2 x 1.5 m extruded wall keep
/// their modelled volume and floor position across wall angles, both faces, and
/// both vertex storage frames.
#[test]
fn recess_12mm_and_50mm_keep_modelled_volume_and_floor_depth() {
    for depth in [0.012_f64, 0.050] {
        let expected_vol = WALL_VOL - depth;
        let cases = [
            ("outer face", SolidBox::pos_y(0.25, 1.25, 0.0, depth, 0.25, 1.25), [depth, WALL_THICK]),
            ("outside start", SolidBox::pos_y(0.25, 1.25, -0.05, depth, 0.25, 1.25), [depth, WALL_THICK]),
            (
                "far face",
                SolidBox::neg_y(0.25, 1.25, WALL_THICK - depth, WALL_THICK, 0.25, 1.25),
                [0.0, WALL_THICK - depth],
            ),
        ];
        for (label, opening, expected_hits) in cases {
            for degrees in [0.0_f64, 0.01, 1.5] {
                let content = model(degrees, &[&[opening][..]]);
                for local_frame in [false, true] {
                    let mesh = cut(&content, local_frame);
                    assert!(
                        strictly_paired_at(&mesh, 1000.0),
                        "{label} depth={depth} deg={degrees} local={local_frame}: open or non-manifold"
                    );
                    let vol = signed_volume(&mesh.positions, &mesh.indices);
                    assert!(
                        (vol - expected_vol).abs() <= VOLUME_TOL_M3,
                        "{label} depth={depth} deg={degrees} local={local_frame}: vol {vol:.6} vs {expected_vol:.6} (diff {:.4} l)",
                        (vol - expected_vol) * 1000.0
                    );
                    let hits = ray_hits_y(&mesh, degrees, 0.63, 0.81);
                    assert_eq!(
                        hits.len(),
                        2,
                        "{label} depth={depth} deg={degrees} local={local_frame}: expected 2 faces, got {hits:?}"
                    );
                    for (&got, &want) in hits.iter().zip(&expected_hits) {
                        assert!(
                            (got - want).abs() <= FLOOR_TOL_M,
                            "{label} depth={depth} deg={degrees} local={local_frame}: plane {got:.6} vs {want:.6}"
                        );
                    }
                }
            }
        }
    }
}

/// #14843: an opening composed of several boxes one behind the other (through
/// or recessed, matching or stepped footprints, single multi-solid or separate
/// opening elements) leaves no thin layer between them and keeps any interior
/// floor at its modelled plane.
#[test]
fn stacked_boxes_behind_each_other_leave_no_thin_layer() {
    let three_through = [
        SolidBox::pos_y(0.25, 1.25, 0.0, 0.06, 0.25, 1.25),
        SolidBox::pos_y(0.25, 1.25, 0.14, WALL_THICK, 0.25, 1.25),
        SolidBox::pos_y(0.25, 1.25, 0.06, 0.14, 0.25, 1.25),
    ];
    let two_recess = [
        SolidBox::pos_y(0.25, 1.25, 0.0, 0.025, 0.25, 1.25),
        SolidBox::pos_y(0.25, 1.25, 0.025, 0.050, 0.25, 1.25),
    ];
    let stepped_through = [
        SolidBox::pos_y(0.15, 1.35, 0.0, 0.08, 0.15, 1.35),
        SolidBox::pos_y(0.25, 1.25, 0.08, WALL_THICK, 0.25, 1.25),
    ];
    let stepped_recess = [
        SolidBox::pos_y(0.15, 1.35, 0.0, 0.03, 0.15, 1.35),
        SolidBox::pos_y(0.25, 1.25, 0.03, 0.08, 0.25, 1.25),
    ];

    let through_multi: &[&[SolidBox]] = &[&three_through[..]];
    let through_sep: &[&[SolidBox]] =
        &[&three_through[0..1], &three_through[1..2], &three_through[2..3]];
    let recess_multi: &[&[SolidBox]] = &[&two_recess[..]];
    let recess_sep: &[&[SolidBox]] = &[&two_recess[0..1], &two_recess[1..2]];

    for degrees in [0.0_f64, 1.5] {
        let through_vol = WALL_VOL - WALL_THICK;
        for (name, groups) in [("3-box multi-solid through", through_multi), ("3-box separate through", through_sep)] {
            let content = model(degrees, groups);
            for local_frame in [false, true] {
                let mesh = cut(&content, local_frame);
                assert!(strictly_paired_at(&mesh, 1000.0), "{name} deg={degrees} local={local_frame}");
                let vol = signed_volume(&mesh.positions, &mesh.indices);
                assert!((vol - through_vol).abs() <= VOLUME_TOL_M3, "{name}: {vol:.6} vs {through_vol:.6}");
                let hits = ray_hits_y(&mesh, degrees, 0.63, 0.81);
                assert!(hits.is_empty(), "{name}: thin layer left at {hits:?}");
            }
        }

        let recess_vol = WALL_VOL - 0.050;
        for (name, groups) in [("2-box multi-solid recess", recess_multi), ("2-box separate recess", recess_sep)] {
            let content = model(degrees, groups);
            for local_frame in [false, true] {
                let mesh = cut(&content, local_frame);
                assert!(strictly_paired_at(&mesh, 1000.0), "{name} deg={degrees} local={local_frame}");
                let vol = signed_volume(&mesh.positions, &mesh.indices);
                assert!((vol - recess_vol).abs() <= VOLUME_TOL_M3, "{name}: {vol:.6} vs {recess_vol:.6}");
                let hits = ray_hits_y(&mesh, degrees, 0.63, 0.81);
                assert_eq!(hits.len(), 2, "{name}: unexpected interior sheet {hits:?}");
                assert!((hits[0] - 0.050).abs() <= FLOOR_TOL_M, "{name}: floor at {:.6}", hits[0]);
            }
        }

        let stepped_through_vol = WALL_VOL - (1.2 * 1.2 * 0.08 + 0.12);
        let content = model(degrees, &[&stepped_through[0..1], &stepped_through[1..2]]);
        for local_frame in [false, true] {
            let mesh = cut(&content, local_frame);
            assert!(strictly_paired_at(&mesh, 1000.0), "stepped through deg={degrees} local={local_frame}");
            let vol = signed_volume(&mesh.positions, &mesh.indices);
            assert!(
                (vol - stepped_through_vol).abs() <= VOLUME_TOL_M3,
                "stepped through: {vol:.6} vs {stepped_through_vol:.6}"
            );
            let hits = ray_hits_y(&mesh, degrees, 0.63, 0.81);
            assert!(hits.is_empty(), "stepped through: thin layer left at {hits:?}");
        }

        let stepped_recess_vol = WALL_VOL - (1.2 * 1.2 * 0.03 + 0.05);
        let content = model(degrees, &[&stepped_recess[0..1], &stepped_recess[1..2]]);
        for local_frame in [false, true] {
            let mesh = cut(&content, local_frame);
            assert!(strictly_paired_at(&mesh, 1000.0), "stepped recess deg={degrees} local={local_frame}");
            let vol = signed_volume(&mesh.positions, &mesh.indices);
            assert!(
                (vol - stepped_recess_vol).abs() <= VOLUME_TOL_M3,
                "stepped recess: {vol:.6} vs {stepped_recess_vol:.6}"
            );
            let inner_hits = ray_hits_y(&mesh, degrees, 0.63, 0.81);
            assert_eq!(inner_hits.len(), 2, "stepped recess inner: {inner_hits:?}");
            assert!((inner_hits[0] - 0.08).abs() <= FLOOR_TOL_M, "stepped recess floor: {:.6}", inner_hits[0]);
            let ledge_hits = ray_hits_y(&mesh, degrees, 0.20, 0.81);
            assert_eq!(ledge_hits.len(), 2, "stepped recess ledge: {ledge_hits:?}");
            assert!((ledge_hits[0] - 0.03).abs() <= FLOOR_TOL_M, "stepped recess ledge: {:.6}", ledge_hits[0]);
        }

        // Broad front box A with two disjoint rear boxes B, C inside A's footprint
        // whose caps straddle a SNAP_GRID midpoint (A.hi = m - 0.4 um, B.lo = m - 1.2 um,
        // C.lo = m + 0.4 um): [A, B, C] and [A, C, B] must stay order-independent.
        let grid_mid = 0.1 - 1310.5 / 65536.0;
        let broad_a = SolidBox::pos_y(0.15, 1.35, 0.0, grid_mid - 4.0e-7, 0.15, 1.35);
        let rear_b = SolidBox::pos_y(0.25, 0.65, grid_mid - 1.2e-6, WALL_THICK, 0.25, 1.25);
        let rear_c = SolidBox::pos_y(0.85, 1.25, grid_mid + 4.0e-7, WALL_THICK, 0.25, 1.25);
        let forked_vol = WALL_VOL - (1.2 * 1.2 * grid_mid + 2.0 * (0.4 * 1.0 * (WALL_THICK - grid_mid)));
        let abc = model(degrees, &[&[broad_a][..], &[rear_b][..], &[rear_c][..]]);
        let acb = model(degrees, &[&[broad_a][..], &[rear_c][..], &[rear_b][..]]);
        for local_frame in [false, true] {
            let mesh_abc = cut(&abc, local_frame);
            let mesh_acb = cut(&acb, local_frame);
            assert_eq!(
                mesh_abc.positions, mesh_acb.positions,
                "forked stepped stack positions diverged across [A,B,C] vs [A,C,B] (deg={degrees} local={local_frame})"
            );
            assert_eq!(
                mesh_abc.indices, mesh_acb.indices,
                "forked stepped stack indices diverged across [A,B,C] vs [A,C,B] (deg={degrees} local={local_frame})"
            );
            assert!(strictly_paired_at(&mesh_abc, 1000.0), "forked stepped stack deg={degrees} local={local_frame}");
            let vol = signed_volume(&mesh_abc.positions, &mesh_abc.indices);
            assert!(
                (vol - forked_vol).abs() <= VOLUME_TOL_M3,
                "forked stepped stack: {vol:.6} vs {forked_vol:.6}"
            );
            assert!(ray_hits_y(&mesh_abc, degrees, 0.45, 0.81).is_empty(), "forked stepped stack B thin layer");
            assert!(ray_hits_y(&mesh_abc, degrees, 1.05, 0.81).is_empty(), "forked stepped stack C thin layer");
            let ledge_hits = ray_hits_y(&mesh_abc, degrees, 0.73, 0.81);
            assert_eq!(ledge_hits.len(), 2, "forked stepped stack ledge: {ledge_hits:?}");
            assert!((ledge_hits[0] - grid_mid).abs() <= FLOOR_TOL_M, "forked stepped stack ledge: {:.6}", ledge_hits[0]);
        }
    }
}

/// #14843: confirm ParamRect itself handles the recesses and stacked boxes
/// (including a sub-µm stepped joint straddling a SNAP_GRID midpoint) rather
/// than silently deferring to the exact kernel.
#[test]
fn param_rect_fires_on_recesses_and_stacked_boxes() {
    use ifc_lite_geometry::rect_fast::take_param_fires;
    const CHILD: &str = "IFC_LITE_TEST_PARAM_14843";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "param_rect_fires_on_recesses_and_stacked_boxes"])
            .env(CHILD, "1")
            .env_remove("IFC_LITE_RECT_FAST")
            .env_remove("IFC_LITE_RECT_PARAM")
            .env("IFC_LITE_CUT_CACHE", "off")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed; 0 failed"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }

    // Halfway between -1310/65536 and -1311/65536 in the wall frame; a 0.8 µm
    // gap straddling it would split onto two SNAP_GRID lines without alignment.
    let grid_mid = 0.1 - 1310.5 / 65536.0;
    let cases: [(&str, String, f64); 5] = [
        (
            "12 mm recess",
            model(0.0, &[&[SolidBox::pos_y(0.25, 1.25, 0.0, 0.012, 0.25, 1.25)][..]]),
            WALL_VOL - 0.012,
        ),
        (
            "50 mm recess",
            model(0.0, &[&[SolidBox::pos_y(0.25, 1.25, 0.0, 0.050, 0.25, 1.25)][..]]),
            WALL_VOL - 0.050,
        ),
        (
            "3-box through",
            model(
                0.0,
                &[&[
                    SolidBox::pos_y(0.25, 1.25, 0.0, 0.06, 0.25, 1.25),
                    SolidBox::pos_y(0.25, 1.25, 0.14, WALL_THICK, 0.25, 1.25),
                    SolidBox::pos_y(0.25, 1.25, 0.06, 0.14, 0.25, 1.25),
                ][..]],
            ),
            WALL_VOL - WALL_THICK,
        ),
        (
            "stepped recess",
            model(
                0.0,
                &[
                    &[SolidBox::pos_y(0.15, 1.35, 0.0, 0.03, 0.15, 1.35)][..],
                    &[SolidBox::pos_y(0.25, 1.25, 0.03, 0.08, 0.25, 1.25)][..],
                ],
            ),
            WALL_VOL - (1.2 * 1.2 * 0.03 + 0.05),
        ),
        (
            "stepped through straddling grid midpoint",
            model(
                0.0,
                &[
                    &[SolidBox::pos_y(0.15, 1.35, 0.0, grid_mid - 4.0e-7, 0.15, 1.35)][..],
                    &[SolidBox::pos_y(0.25, 1.25, grid_mid + 4.0e-7, WALL_THICK, 0.25, 1.25)][..],
                ],
            ),
            WALL_VOL - (1.2 * 1.2 * grid_mid + (WALL_THICK - grid_mid)),
        ),
    ];

    for (name, content, expected_vol) in cases {
        for local_frame in [false, true] {
            let _ = take_param_fires();
            let mesh = cut(&content, local_frame);
            assert_eq!(take_param_fires(), 1, "{name} local={local_frame}: ParamRect must fire");
            let vol = signed_volume(&mesh.positions, &mesh.indices);
            assert!(
                (vol - expected_vol).abs() <= VOLUME_TOL_M3,
                "{name} local={local_frame}: {vol:.6} vs {expected_vol:.6}"
            );
        }
    }

    // Order-independent alignment of a 3-box contact group straddling a SNAP_GRID
    // midpoint (A.hi = m - 0.4 um, B.lo = m - 1.2 um, C.lo = m + 0.4 um): common
    // midpoint plane m - 0.4 um stays within 0.8 um (<= 1 um) of every cap.
    let broad_a = SolidBox::pos_y(0.15, 1.35, 0.0, grid_mid - 4.0e-7, 0.15, 1.35);
    let rear_b = SolidBox::pos_y(0.25, 0.65, grid_mid - 1.2e-6, WALL_THICK, 0.25, 1.25);
    let rear_c = SolidBox::pos_y(0.85, 1.25, grid_mid + 4.0e-7, WALL_THICK, 0.25, 1.25);
    let forked_vol = WALL_VOL - (1.2 * 1.2 * grid_mid + 2.0 * (0.4 * 1.0 * (WALL_THICK - grid_mid)));
    let forked_abc = model(0.0, &[&[broad_a][..], &[rear_b][..], &[rear_c][..]]);
    let forked_acb = model(0.0, &[&[broad_a][..], &[rear_c][..], &[rear_b][..]]);
    for local_frame in [false, true] {
        let _ = take_param_fires();
        let mesh_abc = cut(&forked_abc, local_frame);
        assert_eq!(take_param_fires(), 1, "forked [A,B,C] local={local_frame}: ParamRect must fire");
        let _ = take_param_fires();
        let mesh_acb = cut(&forked_acb, local_frame);
        assert_eq!(take_param_fires(), 1, "forked [A,C,B] local={local_frame}: ParamRect must fire");
        assert_eq!(mesh_abc.positions, mesh_acb.positions, "forked positions must match across permutations");
        assert_eq!(mesh_abc.indices, mesh_acb.indices, "forked indices must match across permutations");
        let vol = signed_volume(&mesh_abc.positions, &mesh_abc.indices);
        assert!(
            (vol - forked_vol).abs() <= VOLUME_TOL_M3,
            "forked local={local_frame}: {vol:.6} vs {forked_vol:.6}"
        );
    }

    // Incompatible 4-box contact chain spanning 2.4 um (> 2 * 1 um) on a SNAP_GRID
    // line: no common plane stays within 1 um of every original cap, so ParamRect
    // must defer deterministically in both input orders.
    let grid_line = 0.1 - 1310.0 / 65536.0;
    let chain_a = SolidBox::pos_y(0.15, 0.65, 0.0, grid_line - 1.2e-6, 0.25, 1.25);
    let chain_b = SolidBox::pos_y(0.45, 0.95, grid_line - 4.0e-7, WALL_THICK, 0.25, 1.25);
    let chain_c = SolidBox::pos_y(0.75, 1.15, 0.0, grid_line + 4.0e-7, 0.25, 1.25);
    let chain_d = SolidBox::pos_y(1.00, 1.35, grid_line + 1.2e-6, WALL_THICK, 0.25, 1.25);
    for (order, content) in [
        ("incompatible [A,B,C,D]", model(0.0, &[&[chain_a][..], &[chain_b][..], &[chain_c][..], &[chain_d][..]])),
        ("incompatible [D,C,B,A]", model(0.0, &[&[chain_d][..], &[chain_c][..], &[chain_b][..], &[chain_a][..]])),
    ] {
        for local_frame in [false, true] {
            let _ = take_param_fires();
            let mesh = cut(&content, local_frame);
            assert_eq!(take_param_fires(), 0, "{order} local={local_frame}: incompatible group must defer");
            assert!(!mesh.positions.is_empty(), "{order} local={local_frame}: fallback cut must produce geometry");
        }
    }

    // #14843: exterior face solid + through-cut must defer symmetrically on
    // both ±Y faces and both input orders for exact contact and ±0.5 µm
    // overlap/gap (public GeometryRouter revert-oracle witness).
    let through = SolidBox::pos_y(0.25, 1.25, 0.0, WALL_THICK, 0.25, 1.25);
    for delta in [-0.5e-6_f64, 0.0, 0.5e-6] {
        let neg_ext = SolidBox::pos_y(0.25, 1.25, -0.1, delta, 0.25, 1.25);
        let pos_ext = SolidBox::pos_y(0.25, 1.25, WALL_THICK - delta, WALL_THICK + 0.1, 0.25, 1.25);
        for (label, a, b) in [
            ("neg [ext,through]", neg_ext, through),
            ("neg [through,ext]", through, neg_ext),
            ("pos [ext,through]", pos_ext, through),
            ("pos [through,ext]", through, pos_ext),
        ] {
            let content = model(0.0, &[&[a][..], &[b][..]]);
            let _ = take_param_fires();
            let mesh = cut(&content, false);
            assert_eq!(take_param_fires(), 0, "{label} delta={delta}: exterior through pair must defer");
            assert!(strictly_paired_at(&mesh, 1000.0), "{label} delta={delta}: fallback must stay closed");
            let vol = signed_volume(&mesh.positions, &mesh.indices);
            assert!(
                (vol - (WALL_VOL - WALL_THICK)).abs() <= VOLUME_TOL_M3,
                "{label} delta={delta}: {vol:.6} vs {:.6}",
                WALL_VOL - WALL_THICK
            );
        }
    }

    // #14843: mirrored 4-box drifted through-chains and nested-sliver A-D
    // variants (standalone and with X) must defer symmetrically in both Y
    // reflections and keep identical fallback closure and volume.
    let bx = |x0, y0, y1| SolidBox::pos_y(0.75 + x0, 1.25, 0.1 + y0, 0.1 + y1, 0.25, 1.25);
    let mirrored_defer_cases: &[(&str, Vec<SolidBox>, f64)] = &[
        (
            "4-box drifted neg",
            vec![bx(0.0, -0.2, -0.1000005), bx(0.0, -0.1, 0.0), bx(0.8e-6, 0.0, 0.0999995), bx(1.6e-6, 0.0999995, 0.1)],
            WALL_VOL - 0.100,
        ),
        (
            "4-box drifted pos",
            vec![bx(1.6e-6, -0.1, -0.0999995), bx(0.8e-6, -0.0999995, 0.0), bx(0.0, 0.0, 0.1), bx(0.0, 0.1000005, 0.2)],
            WALL_VOL - 0.100,
        ),
        (
            "A-D r3 standalone neg",
            vec![bx(1.6e-6, -0.1, -0.05), bx(0.8e-6, -0.05, 0.0), bx(0.0, -0.5e-6, -0.3e-6), bx(-0.1, 0.0, 0.1)],
            WALL_VOL - 0.110,
        ),
        (
            "A-D r3 standalone pos",
            vec![bx(-0.1, -0.1, 0.0), bx(0.0, 0.3e-6, 0.5e-6), bx(0.8e-6, 0.0, 0.05), bx(1.6e-6, 0.05, 0.1)],
            WALL_VOL - 0.110,
        ),
        (
            "A-D r3 with X neg",
            vec![bx(1.6e-6, -0.2, -0.1000005), bx(1.6e-6, -0.1, -0.05), bx(0.8e-6, -0.05, 0.0), bx(0.0, -0.5e-6, -0.3e-6), bx(-0.1, 0.0, 0.1)],
            WALL_VOL - 0.110,
        ),
        (
            "A-D r3 with X pos",
            vec![bx(-0.1, -0.1, 0.0), bx(0.0, 0.3e-6, 0.5e-6), bx(0.8e-6, 0.0, 0.05), bx(1.6e-6, 0.05, 0.1), bx(1.6e-6, 0.1000005, 0.2)],
            WALL_VOL - 0.110,
        ),
        (
            "A-D r4 standalone neg",
            vec![bx(0.0, -0.1, -0.05), bx(0.8e-6, -0.05, 0.0), bx(1.6e-6, 0.1e-6, 0.5e-6), bx(2.4e-6, 0.0, 0.1)],
            WALL_VOL - 0.100,
        ),
        (
            "A-D r4 standalone pos",
            vec![bx(2.4e-6, -0.1, 0.0), bx(1.6e-6, -0.5e-6, -0.1e-6), bx(0.8e-6, 0.0, 0.05), bx(0.0, 0.05, 0.1)],
            WALL_VOL - 0.100,
        ),
        (
            "A-D r4 with X neg",
            vec![bx(0.0, -0.2, -0.1000005), bx(0.0, -0.1, -0.05), bx(0.8e-6, -0.05, 0.0), bx(1.6e-6, 0.1e-6, 0.5e-6), bx(2.4e-6, 0.0, 0.1)],
            WALL_VOL - 0.100,
        ),
        (
            "A-D r4 with X pos",
            vec![bx(2.4e-6, -0.1, 0.0), bx(1.6e-6, -0.5e-6, -0.1e-6), bx(0.8e-6, 0.0, 0.05), bx(0.0, 0.05, 0.1), bx(0.0, 0.1000005, 0.2)],
            WALL_VOL - 0.100,
        ),
    ];
    for (label, boxes, expected_vol) in mirrored_defer_cases {
        let groups: Vec<&[SolidBox]> = boxes.iter().map(std::slice::from_ref).collect();
        let content = model(0.0, &groups);
        let _ = take_param_fires();
        let mesh = cut(&content, false);
        assert_eq!(take_param_fires(), 0, "{label}: must defer symmetrically out of ParamRect");
        assert!(strictly_paired_at(&mesh, 1000.0), "{label}: fallback cut must stay closed");
        let vol = signed_volume(&mesh.positions, &mesh.indices);
        assert!(
            (vol - expected_vol).abs() <= VOLUME_TOL_M3,
            "{label}: {vol:.6} vs {expected_vol:.6}"
        );
    }
}
