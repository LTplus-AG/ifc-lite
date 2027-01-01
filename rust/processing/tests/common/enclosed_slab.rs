// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One slab or wall with openings in it, as IFC text, and what comes out of it
//! (#14136).

#[path = "host_volume.rs"]
mod host_volume;
pub use host_volume::volume;
use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult, TessellationQuality};
use ifc_lite_testkit::mesh::{open_edges, Key};

pub const HOST: u32 = 30;
/// Cover between the opening and each face of the host.
pub const GAP: f64 = 0.005;

#[derive(Clone, Copy, PartialEq)]
pub enum Body {
    /// An L-shaped profile, extruded.
    LShaped,
    /// A rectangular plate as a faceted BREP.
    Brep,
    /// The same plate with every face loop reversed: all faces point inward.
    BrepReversed,
}

/// Thickness of the slabs.
pub const THICKNESS: f64 = 0.4;

/// The outline of the host, 4 x 4 m. The L lacks a 0.8 x 0.8 m corner.
pub fn outline(body: Body) -> &'static [[f64; 2]] {
    match body {
        Body::LShaped => &[[-2., -2.], [2., -2.], [2., 1.2], [1.2, 1.2], [1.2, 2.], [-2., 2.]],
        Body::Brep | Body::BrepReversed => &[[-2., -2.], [2., -2.], [2., 2.], [-2., 2.]],
    }
}

pub fn outline_area(body: Body) -> f64 {
    if body == Body::LShaped { 16.0 - 0.64 } else { 16.0 }
}

/// `host` (an entity keyword and what follows its shape), `thickness` metres
/// thick along `axis`, voided by one square opening of side `side` that stops
/// [`GAP`] short of both faces.
pub fn model(host: (&str, &str), body: Body, axis: &str, thickness: f64, side: f64) -> String {
    model_with_gap(host, body, axis, thickness, side, GAP)
}

/// [`model`] with an opening that stops `gap` short of both faces.
pub fn model_with_gap(
    (keyword, tail): (&str, &str),
    body: Body,
    axis: &str,
    thickness: f64,
    side: f64,
    gap: f64,
) -> String {
    let ring = outline(body);
    let n = ring.len();
    let mut lines = Vec::new();
    let refs = |ids: &[usize]| ids.iter().map(|i| format!("#{i}")).collect::<Vec<_>>().join(",");
    let item = match body {
        Body::LShaped => {
            for (k, [x, y]) in ring.iter().enumerate() {
                lines.push(format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?}));", 100 + k));
            }
            let closed: Vec<usize> = (0..=n).map(|k| 100 + k % n).collect();
            lines.push(format!("#200=IFCPOLYLINE(({}));", refs(&closed)));
            lines.push("#201=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#200);".into());
            format!("IFCEXTRUDEDAREASOLID(#201,#5,#3,{thickness:?})")
        }
        Body::Brep | Body::BrepReversed => {
            for (k, [x, y]) in ring.iter().enumerate() {
                lines.push(format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?},0.));", 100 + k));
                lines.push(format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?},{thickness:?}));", 120 + k));
            }
            let mut faces = vec![(0..n).rev().map(|k| 100 + k).collect::<Vec<_>>(), (120..120 + n).collect()];
            faces.extend((0..n).map(|k| vec![100 + k, 100 + (k + 1) % n, 120 + (k + 1) % n, 120 + k]));
            if body == Body::BrepReversed {
                faces.iter_mut().for_each(|face| face.reverse());
            }
            for (f, face) in faces.iter().enumerate() {
                let id = 140 + 3 * f;
                lines.push(format!("#{id}=IFCPOLYLOOP(({}));", refs(face)));
                lines.push(format!("#{}=IFCFACEOUTERBOUND(#{id},.T.);", id + 1));
                lines.push(format!("#{}=IFCFACE((#{}));", id + 2, id + 1));
            }
            let ids: Vec<usize> = (0..faces.len()).map(|f| 142 + 3 * f).collect();
            lines.push(format!("#201=IFCCLOSEDSHELL(({}));", refs(&ids)));
            "IFCFACETEDBREP(#201)".into()
        }
    };
    let kind = if body == Body::LShaped { "SweptSolid" } else { "Brep" };
    let depth = thickness - 2.0 * gap;
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((1.,0.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCDIRECTION({axis});
#5=IFCAXIS2PLACEMENT3D(#1,$,$);
#6=IFCAXIS2PLACEMENT3D(#1,#4,#2);
#7=IFCLOCALPLACEMENT($,#6);
#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCUNITASSIGNMENT((#9));
#11=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#8),#10);
{lines}
#20={item};
#21=IFCSHAPEREPRESENTATION(#8,'Body','{kind}',(#20));
#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#21));
#{HOST}={keyword}('0000000000000000000002',$,'Host',$,$,#7,#22,{tail});
#40=IFCCARTESIANPOINT((0.,0.));
#41=IFCAXIS2PLACEMENT2D(#40,$);
#42=IFCRECTANGLEPROFILEDEF(.AREA.,$,#41,{side:?},{side:?});
#43=IFCCARTESIANPOINT((0.,0.,{gap:?}));
#44=IFCAXIS2PLACEMENT3D(#43,$,$);
#45=IFCEXTRUDEDAREASOLID(#42,#44,#3,{depth:?});
#46=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#45));
#47=IFCPRODUCTDEFINITIONSHAPE($,$,(#46));
#50=IFCOPENINGELEMENT('0000000000000000000003',$,'Opening',$,$,#7,#47,$,$);
#51=IFCRELVOIDSELEMENT('0000000000000000000004',$,$,$,#{HOST},#50);
ENDSEC;
END-ISO-10303-21;
",
        lines = lines.join("\n"),
    )
}

/// Total area of the host's two outer faces across `axis`: a hole through the
/// host is missing from both, a cavity from neither.
pub fn face_area(result: &ProcessingResult, axis: usize) -> f64 {
    let hosts = || result.meshes.iter().filter(|m| m.express_id == HOST);
    let at = |m: &ifc_lite_processing::MeshData, i: u32, k: usize| f64::from(m.positions[i as usize * 3 + k]) + m.origin[k];
    let along: Vec<f64> = hosts().flat_map(|m| m.indices.iter().map(move |&i| at(m, i, axis))).collect();
    let (lo, hi) = along.iter().fold((f64::MAX, f64::MIN), |(lo, hi), &v| (lo.min(v), hi.max(v)));
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    hosts()
        .flat_map(|m| m.indices.chunks_exact(3).map(move |t| (m, [t[0], t[1], t[2]])))
        .filter(|(m, t)| [lo, hi].iter().any(|face| t.iter().all(|&i| (at(m, i, axis) - face).abs() < 1.0e-4)))
        .map(|(m, [a, b, c])| {
            let edge = |p: u32| [at(m, p, u) - at(m, a, u), at(m, p, v) - at(m, a, v)];
            let (e, f) = (edge(b), edge(c));
            (e[0] * f[1] - e[1] * f[0]).abs() * 0.5
        })
        .sum()
}

/// The processed model, with its host checked to be closed. A panic on a
/// worker thread leaves no message in the test's own output, so it is repeated.
pub fn processed(content: &str, what: &str) -> ProcessingResult {
    processed_at(TessellationQuality::Medium, content, what)
}

pub fn processed_at(quality: TessellationQuality, content: &str, what: &str) -> ProcessingResult {
    let request = ProcessingRequest::full_pass().quality(quality);
    let result = std::panic::catch_unwind(|| process(content.as_bytes(), &request, &mut ()));
    let result = result.unwrap_or_else(|panic| {
        let text = panic.downcast_ref::<String>().map(String::as_str);
        panic!("{what}: processing panicked: {}", text.or(panic.downcast_ref::<&str>().copied()).unwrap_or("no text"))
    });
    let open: usize = (result.meshes.iter())
        .filter(|m| m.express_id == HOST)
        .map(|m| open_edges(&m.positions, &m.indices, Key::Bits))
        .sum();
    let (failures, volume) = (result.stats.total_csg_failures, volume(&result, HOST));
    assert!(failures == 0 && open == 0, "{what}: {failures} failed cuts, {open} open edges, volume {volume}");
    result
}

/// The host's volume is the expected one, to 0.1 litres.
pub fn assert_volume(what: &str, result: &ProcessingResult, expected: f64) {
    let actual = volume(result, HOST);
    assert!((actual - expected).abs() < 1.0e-4, "{what}: volume {actual}, expected {expected}");
}

/// A further opening of the host, about its centre.
#[derive(Clone, Copy)]
pub enum Plan {
    Rect { at: [f64; 2], size: [f64; 2] },
    Round { at: [f64; 2], radius: f64 },
}

/// Add openings that go through the slab, 100 mm past both faces.
pub fn with_shafts(model: &str, shafts: &[Plan]) -> String {
    with_openings(model, 1_000, shafts, [-0.1, THICKNESS + 0.1])
}

/// Add void formers as thick as the one in `model`.
pub fn with_formers(model: &str, formers: &[Plan]) -> String {
    with_openings(model, 100_000, formers, [GAP, THICKNESS - GAP])
}

/// Openings from height `lo` to `hi`, with entity ids from `first` on.
fn with_openings(model: &str, first: usize, plans: &[Plan], [lo, hi]: [f64; 2]) -> String {
    let mut lines = String::new();
    for (i, plan) in plans.iter().enumerate() {
        let id = |k: usize| first + 20 * i + k;
        let ([x, y], profile) = match *plan {
            Plan::Rect { at, size: [w, h] } => (at, format!("IFCRECTANGLEPROFILEDEF(.AREA.,$,#{},{w:?},{h:?})", id(1))),
            Plan::Round { at, radius } => (at, format!("IFCCIRCLEPROFILEDEF(.AREA.,$,#{},{radius:?})", id(1))),
        };
        lines += &format!(
            "#{}=IFCCARTESIANPOINT(({x:?},{y:?}));
#{}=IFCAXIS2PLACEMENT2D(#{},$);
#{}={profile};
#{}=IFCCARTESIANPOINT((0.,0.,{lo:?}));
#{}=IFCAXIS2PLACEMENT3D(#{},$,$);
#{}=IFCEXTRUDEDAREASOLID(#{},#{},#3,{:?});
#{}=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCOPENINGELEMENT('{:022}',$,'Opening',$,$,#7,#{},$,$);
#{}=IFCRELVOIDSELEMENT('{:022}',$,$,$,#{HOST},#{});
",
            id(0), id(1), id(0), id(2), id(3), id(4), id(3), id(5), id(2), id(4), hi - lo,
            id(6), id(5), id(7), id(6), id(8), id(8), id(7), id(9), id(9), id(8),
        );
    }
    model.replace("ENDSEC;\nEND-ISO", &format!("{lines}ENDSEC;\nEND-ISO"))
}

/// A slab, voided by one opening of side `side` in its middle.
pub fn slab(body: Body, side: f64) -> String {
    model(("IFCSLAB", "$,.FLOOR."), body, "(0.,0.,1.)", THICKNESS, side)
}

/// `model` without that opening.
pub fn without_the_middle_opening(model: &str) -> String {
    let voids = format!("#51=IFCRELVOIDSELEMENT('0000000000000000000004',$,$,$,#{HOST},#50);\n");
    assert!(model.contains(&voids));
    model.replace(&voids, "")
}
