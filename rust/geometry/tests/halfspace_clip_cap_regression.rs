// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression: an unbounded `IfcHalfSpaceSolid` DIFFERENCE must yield a
//! watertight, correctly-wound solid.
//!
//! The pure-Rust kernel consolidation (#1024) deleted the in-tree BSP kernel
//! along with the polygon cap that closed the cut cross-section on the fast
//! plane-clip path (`clip_mesh_with_half_space`), but kept that path for
//! unbounded `IfcHalfSpaceSolid` operands. With no cap, every roof-trim clip
//! came out as an OPEN, inverted shell — negative signed volume and dozens of
//! open boundary edges — instead of a solid.
//!
//! AC20-FZK-Haus `Wand-Ext-OG-2` (#67536) and `Wand-Ext-OG-4` (#75347) are
//! roof-clipped upper walls whose `Body` is
//! `IfcBooleanClippingResult(.DIFFERENCE., extrusion, IfcHalfSpaceSolid)` and
//! that carry NO void — the exact regressed path. Pre-fix each came out as
//! 14 tris / −8.4 m³ / 16 open edges; with the section capped they are
//! 20 tris / +2.06 m³ / 0 open edges.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use std::collections::HashMap;

/// Load a fixture, distinguishing a genuinely absent file from a broken
/// read. `NotFound` is the fresh-clone case (`pnpm fixtures` not run yet):
/// skip unless `IFC_LITE_REQUIRE_FIXTURES=1`, in which case panic naming
/// the path, matching every other skip-on-missing test in this crate. Any
/// other `io::Error` (permission denied, corrupt read, ...) means the
/// environment is broken rather than merely missing an optional download,
/// so it panics unconditionally regardless of the flag.
fn fixture(rel: &str) -> Option<String> {
    ifc_lite_testkit::fixture_text(rel)
}

fn process_element_only(content: &str, host_id: u32) -> Option<Mesh> {
    let entity_index = build_entity_index(content);
    let mut decoder = EntityDecoder::with_index(content, entity_index);
    let entity = decoder.decode_by_id(host_id).ok()?;
    let router = GeometryRouter::with_scale(1.0);
    router.process_element(&entity, &mut decoder).ok()
}

/// Open boundary edges (directed half-edges that do not pair), vertices welded
/// on a 1 mm grid. A watertight solid returns 0.
fn open_boundary_edges(m: &Mesh) -> usize {
    open_boundary_edges_on(m, 1.0e-3)
}

/// [`open_boundary_edges`] on a grid of `cell` mesh units.
fn open_boundary_edges_on(m: &Mesh, cell: f64) -> usize {
    let key = |i: usize| -> (i64, i64, i64) {
        (
            (m.positions[i * 3] as f64 / cell).round() as i64,
            (m.positions[i * 3 + 1] as f64 / cell).round() as i64,
            (m.positions[i * 3 + 2] as f64 / cell).round() as i64,
        )
    };
    let mut vid: HashMap<(i64, i64, i64), u32> = HashMap::new();
    let mut bal: HashMap<(u32, u32), i32> = HashMap::new();
    for tri in m.indices.chunks_exact(3) {
        let mut id = [0u32; 3];
        for (j, &vi) in tri.iter().enumerate() {
            let k = key(vi as usize);
            let n = vid.len() as u32;
            id[j] = *vid.entry(k).or_insert(n);
        }
        for (x, y) in [(id[0], id[1]), (id[1], id[2]), (id[2], id[0])] {
            let (kk, s) = if x < y { ((x, y), 1) } else { ((y, x), -1) };
            *bal.entry(kk).or_insert(0) += s;
        }
    }
    bal.values().filter(|&&v| v != 0).count()
}

fn signed_volume(m: &Mesh) -> f64 {
    let p = |i: usize| {
        [
            m.positions[i * 3] as f64,
            m.positions[i * 3 + 1] as f64,
            m.positions[i * 3 + 2] as f64,
        ]
    };
    let mut vol = 0.0;
    for tri in m.indices.chunks_exact(3) {
        let (a, b, c) = (p(tri[0] as usize), p(tri[1] as usize), p(tri[2] as usize));
        vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0]))
            / 6.0;
    }
    vol
}

#[test]
fn roof_clipped_walls_are_watertight_solids() {
    let Some(content) = fixture("ara3d/AC20-FZK-Haus.ifc") else {
        eprintln!("AC20-FZK-Haus fixture not staged; skipping");
        return;
    };
    // Wand-Ext-OG-2 (#67536) and Wand-Ext-OG-4 (#75347): roof-clipped, no void —
    // the exact `clip_mesh_with_half_space` path that #1024 left uncapped.
    for id in [67536u32, 75347] {
        let mesh =
            process_element_only(&content, id).unwrap_or_else(|| panic!("#{id} should process"));
        assert!(!mesh.is_empty(), "#{id} produced no geometry");

        let open = open_boundary_edges(&mesh);
        assert_eq!(
            open, 0,
            "#{id}: roof clip must be capped & watertight (16 open edges before the fix)"
        );

        let vol = signed_volume(&mesh);
        assert!(
            vol > 0.5,
            "#{id}: must be a positive-volume solid \
             (was inverted/negative before the fix), got {vol}"
        );
    }
}

/// #5314: the clipping plane passes through a host edge. A collapsed sliver
/// must not hide a real section edge from the cap builder.
#[test]
fn edge_grazing_halfspace_clip_is_watertight() {
    let inline = include_str!("fixtures/issue_5314_halfspace_edge.ifc");
    let inline_mesh = process_element_only(inline, 30).expect("inline IfcMember #30 should process");
    assert_edge_clip_mesh(&inline_mesh, "inline #30");

    let Some(holter) = fixture("ara3d/ISSUE_053_20181220Holter_Tower_10.ifc") else {
        eprintln!("Holter fixture absent; run pnpm fixtures");
        return;
    };
    let mesh = process_element_only(&holter, 148571).expect("Holter IfcMember #148571 should process");
    assert_edge_clip_mesh(&mesh, "Holter #148571");
}

fn assert_edge_clip_mesh(mesh: &Mesh, label: &str) {
    assert_eq!(open_boundary_edges(mesh), 0, "{label}: cut section must be closed");
    // The source prism is 60.00042 x 127.99931 x 300.00067 mm. The plane
    // removes x mm of height at each x, so integrate (depth - x) over width.
    let width = 60.0004196167;
    let height = 38.9995574951 + 88.99974823;
    let depth = 300.00067435;
    let expected = height * width * (depth - width / 2.0);
    let volume = signed_volume(mesh);
    assert!((volume / expected - 1.0).abs() < 1e-5, "{label}: volume={volume}, expected={expected}");
}

/// [`clipped_outline`] of the rectangle `x` by `y`.
fn clipped_prism(
    x: [&str; 2],
    y: [&str; 2],
    z0: &str,
    depth: &str,
    point: &str,
    normal: &str,
) -> String {
    let ([x0, x1], [y0, y1]) = (x, y);
    clipped_outline(
        &[[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
        z0,
        depth,
        point,
        normal,
    )
}

/// An `IfcMember` (#30): the prism of `outline`, `depth` high from `z0`, less
/// the half-space of the plane through `point` along `normal`.
fn clipped_outline(
    outline: &[[&str; 2]],
    z0: &str,
    depth: &str,
    point: &str,
    normal: &str,
) -> String {
    let corners: String = (100..)
        .zip(outline)
        .map(|(id, [x, y])| format!("#{id}=IFCCARTESIANPOINT(({x},{y}));\n"))
        .collect();
    let ring: String = (100..)
        .zip(outline)
        .map(|(id, _)| format!("#{id},"))
        .collect();
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
         #3=IFCCARTESIANPOINT((0.,0.,0.));\n#4=IFCAXIS2PLACEMENT3D(#3,$,$);\n\
         #5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n\
         #6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);\n\
         {corners}#14=IFCPOLYLINE(({ring}#100));\n#15=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'',#14);\n\
         #16=IFCDIRECTION((0.,0.,1.));\n#17=IFCCARTESIANPOINT((0.,0.,{z0}));\n\
         #18=IFCAXIS2PLACEMENT3D(#17,$,$);\n#19=IFCEXTRUDEDAREASOLID(#15,#18,#16,{depth});\n\
         #20=IFCCARTESIANPOINT(({point}));\n#21=IFCDIRECTION(({normal}));\n\
         #23=IFCAXIS2PLACEMENT3D(#20,#21,$);\n#24=IFCPLANE(#23);\n#25=IFCHALFSPACESOLID(#24,.T.);\n\
         #26=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#19,#25);\n\
         #27=IFCSHAPEREPRESENTATION(#6,'Body','Clipping',(#26));\n\
         #28=IFCPRODUCTDEFINITIONSHAPE($,$,(#27));\n#29=IFCLOCALPLACEMENT($,#4);\n\
         #30=IFCMEMBER('0000000000000000000000',$,'m',$,$,#29,#28,$);\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// The member of [`clipped_prism`] drawn through an `IfcMappedItem`, with the
/// half-space on the other side of its plane (`AgreementFlag` `.F.`).
fn mapped_with_the_other_side(ifc: &str) -> String {
    let mut out = ifc.to_string();
    for (from, to) in [
        ("IFCHALFSPACESOLID(#24,.T.)", "IFCHALFSPACESOLID(#24,.F.)"),
        (
            "#28=IFCPRODUCTDEFINITIONSHAPE($,$,(#27));",
            "#28=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));\n\
             #31=IFCREPRESENTATIONMAP(#4,#27);\n\
             #32=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#3,1.,$);\n\
             #33=IFCMAPPEDITEM(#31,#32);\n\
             #34=IFCSHAPEREPRESENTATION(#6,'Body','MappedRepresentation',(#33));",
        ),
    ] {
        assert_eq!(out.matches(from).count(), 1, "{from}");
        out = out.replace(from, to);
    }
    out
}

/// #14118: a host edge that touches the clip plane lies beside it by the f32
/// rounding of the extrusion, or by the author's own. The clip keeps such an
/// edge when it is behind the plane by less than its epsilon. The section runs
/// through the edge, so the cap has to look as far as the clip did, or the
/// ring stays broken there and the whole cut is left open.
#[test]
fn a_host_edge_the_clip_kept_behind_the_plane_still_closes_the_section_14118() {
    let cases = [
        // The top is drawn at 37.50011: 3082.5641 in f32, less 3045.0641.
        (
            "rounded depth",
            clipped_prism(
                ["-30.", "30."],
                ["-37.5", "162.5"],
                "-3045.0641",
                "3082.5641",
                "0.,0.,0.",
                "0.,-1.,-1.",
            ),
            0.01,
            60.0 * (200.0 * 3045.0641 - 12_500.0),
        ),
        // The same cut as a mapped member, its plane facing the other way.
        (
            "mapped, other side",
            mapped_with_the_other_side(&clipped_prism(
                ["-30.", "30."],
                ["-37.5", "162.5"],
                "-3045.0641",
                "3082.5641",
                "0.,0.,0.",
                "0.,1.,1.",
            )),
            0.01,
            60.0 * (200.0 * 3045.0641 - 12_500.0),
        ),
        // Same edge, but the long part is removed. The part that stays is
        // small, and its own coordinates give an epsilon that is too short.
        (
            "long part removed",
            clipped_prism(
                ["-30.", "30."],
                ["-37.5", "162.5"],
                "-3045.0643",
                "3082.5643",
                "0.,0.,0.",
                "0.,1.,1.",
            ),
            0.01,
            60.0 * 200.0 * 200.0 / 2.0,
        ),
        // Authored 0.0000225 beside the plane, as exporters do.
        (
            "authored offset",
            clipped_prism(
                ["2.25E-5", "60."],
                ["-89.", "39."],
                "0.",
                "825.",
                "0.,0.,0.",
                "-1.,0.,1.",
            ),
            0.01,
            128.0 * (60.0 * 825.0 - 1_800.0),
        ),
        // A metre file: 1.8 micrometres, over the clip's fixed 1e-6 floor.
        (
            "metres",
            clipped_prism(
                ["0.", "11.0577"],
                ["-0.25", "0."],
                "0.",
                "0.9",
                "1.8E-6,0.,0.",
                "0.998,0.067,0.",
            ),
            1.0e-4,
            0.9 * (0.25 * 11.0577 - 0.067 / 0.998 * 0.25 * 0.25 / 2.0),
        ),
    ];
    let failed: Vec<String> = cases
        .iter()
        .filter_map(|(label, ifc, cell, expected)| {
            let mesh = process_element_only(ifc, 30)
                .unwrap_or_else(|| panic!("{label}: the member should process"));
            let (open, volume) = (open_boundary_edges_on(&mesh, *cell), signed_volume(&mesh));
            let solid = open == 0 && (volume / expected - 1.0).abs() < 1.0e-5;
            (!solid).then(|| {
                format!("{label}: {open} open edges, volume {volume}, expected {expected}")
            })
        })
        .collect();
    assert!(failed.is_empty(), "{failed:#?}");
}

/// #14118: two corners 0.07 mm apart, both kept 0.00035 mm behind the plane,
/// share one 0.084 mm weld cell. The cap is built on one of them, so the walls
/// have to move onto that one as well, or a slit of no width stays open beside
/// the cap.
#[test]
fn two_corners_the_clip_kept_in_one_weld_cell_leave_no_slit_14118() {
    let outline = [
        ["8000.", "0."],
        ["0.", "0."],
        ["0.", "-250."],
        ["3999.98", "-250."],
        ["4000.05", "-250."],
        ["8000.", "-250."],
    ];
    let ifc = clipped_outline(&outline, "0.", "2500.", "0.,-250.,2499.9995", "0.,-1.,-1.");
    let mesh = process_element_only(&ifc, 30).expect("the member should process");
    assert_eq!(open_boundary_edges_on(&mesh, 0.01), 0);
    let volume = signed_volume(&mesh);
    let expected = 8000.0 * (250.0 * 2249.9995 + 31_250.0);
    assert!(
        (volume / expected - 1.0).abs() < 1.0e-5,
        "volume {volume}, expected {expected}"
    );
}
