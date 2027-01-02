// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Swept solids whose OWN coordinates are survey coordinates, end to end: the
//! product placement is the identity and the solid's `Position`, or its
//! profile, is what lies at easting / northing. #7690 fixed the same class for
//! mapped face sets.
//!
//! The f32 grid is 0.25 m at 2,600,000 m and 0.5 m at 5,400,000 m, so a solid
//! narrowed there before the RTC offset is subtracted loses its thickness: a
//! 5 x 0.3 x 3 m wall shipped 3.75 m3 on the Swiss grid and 7.5 m3 in UTM
//! instead of 4.5, and a 0.2 m wall in UTM shipped nothing.
//!
//! Every case runs with absolute and with per-element positions (the native and
//! the viewer default) and is measured in world coordinates, in f64.

use ifc_lite_geometry::local_frame_set_enabled_override;
use ifc_lite_processing::{process, MeshData, ProcessingRequest, ProcessingResult};
use std::sync::Mutex;

type Ring = Vec<[f64; 2]>;

const SWISS: [f64; 3] = [2_600_000.0, 1_200_000.0, 400.0];
const UTM: [f64; 3] = [500_000.0, 5_400_000.0, 100.0];
/// Beyond the 10 km threshold, where the f32 grid is 2 and 8 mm.
const NEARER: [[f64; 3]; 2] = [[20_000.0, 7_000.0, 0.0], [100_000.0, 60_000.0, 0.0]];

/// Metres, and cubic metres: a tenth of the smallest error reported at 20 km.
const TOLERANCE: f64 = 2e-4;
/// Cubic metres, for a wall cut in a turned frame: the cut moves each vertex to
/// a grid of 2^-16 m, so the two faces of 14 m2 can lose or gain that much.
const CUT_TOLERANCE: f64 = 5e-4;

/// File units per metre for the units longer than one.
const KILOMETRE: f64 = 0.001;
const MILE: f64 = 1.0 / METRES_PER_MILE;
const METRES_PER_MILE: f64 = 1_609.344;

const PRODUCT: u32 = 10;
/// Free entity ids for the records of a single test.
const EXTRA: u32 = 500;

fn rect(x: f64, y: f64, w: f64, h: f64) -> Ring {
    vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
}

fn turned(ring: &[[f64; 2]], angle: f64) -> Ring {
    let (s, c) = angle.sin_cos();
    ring.iter().map(|p| [c * p[0] - s * p[1], s * p[0] + c * p[1]]).collect()
}

fn moved(ring: &[[f64; 2]], by: [f64; 3]) -> Ring {
    ring.iter().map(|p| [p[0] + by[0], p[1] + by[1]]).collect()
}

fn list(values: &[f64]) -> String {
    // Fixed point, since Rust's `1e-5` is no STEP real; 15 places, since a
    // direction turns a survey coordinate.
    values.iter().map(|v| format!("{v:.15}")).collect::<Vec<_>>().join(",")
}

/// Records `id ..= id + 90` of an arbitrary profile over `ring`, times `unit`.
fn profile(id: u32, ring: &[[f64; 2]], unit: f64) -> String {
    let mut text = format!("#{id}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});\n", id + 1);
    let mut ids = Vec::new();
    for (k, p) in ring.iter().enumerate() {
        let point = id + 2 + k as u32;
        text += &format!("#{point}=IFCCARTESIANPOINT(({}));\n", list(&p.map(|v| v * unit)));
        ids.push(format!("#{point}"));
    }
    ids.push(ids[0].clone());
    text + &format!("#{}=IFCPOLYLINE(({}));\n", id + 1, ids.join(","))
}

/// `#id = IfcAxis2Placement3D` at `at`, axes along the world's, plus its point.
fn placement(id: u32, at: [f64; 3], unit: f64) -> String {
    format!("#{id}=IFCAXIS2PLACEMENT3D(#{p},$,$);\n#{p}=IFCCARTESIANPOINT(({}));\n", list(&at.map(|v| v * unit)), p = id + 1)
}

/// An upright extrusion `#id` (records up to `id + 99`).
fn extrusion(id: u32, ring: &[[f64; 2]], at: [f64; 3], depth: f64, unit: f64) -> String {
    format!("#{id}=IFCEXTRUDEDAREASOLID(#{},#{},#7,{});\n", id + 3, id + 1, list(&[depth * unit]))
        + &placement(id + 1, at, unit)
        + &profile(id + 3, ring, unit)
}

/// The faces of an upright solid over a ring of four, as indices from 0 into
/// [`corners`], seen from outside.
const FACES: [[usize; 4]; 6] = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];

/// `ring` at the height of `at` and `depth` above it.
fn corners(ring: &[[f64; 2]], at: [f64; 3], depth: f64) -> Vec<String> {
    let drawn = moved(ring, at);
    [at[2], at[2] + depth].iter().flat_map(|&z| drawn.iter().map(move |p| list(&[p[0], p[1], z]))).collect()
}

/// The same solid as [`extrusion`] of a ring of four, as a triangulated face
/// set `#id`, in metres.
fn face_set(id: u32, ring: &[[f64; 2]], at: [f64; 3], depth: f64) -> String {
    let points: Vec<_> = corners(ring, at, depth).iter().map(|p| format!("({p})")).collect();
    let triangles: Vec<_> = FACES
        .iter()
        .flat_map(|&[a, b, c, d]| [[a, b, c], [a, c, d]])
        .map(|t| format!("({},{},{})", t[0] + 1, t[1] + 1, t[2] + 1))
        .collect();
    format!("#{id}=IFCTRIANGULATEDFACESET(#{},$,.T.,({}),$);\n", id + 1, triangles.join(","))
        + &format!("#{}=IFCCARTESIANPOINTLIST3D(({}));\n", id + 1, points.join(","))
}

/// The same solid as an `IfcFacetedBrep` `#id` (records up to `id + 30`).
fn brep(id: u32, ring: &[[f64; 2]], at: [f64; 3], depth: f64) -> String {
    let mut text = String::new();
    for (k, p) in corners(ring, at, depth).iter().enumerate() {
        text += &format!("#{}=IFCCARTESIANPOINT(({p}));\n", id + 2 + k as u32);
    }
    let mut faces = Vec::new();
    for (k, face) in FACES.iter().enumerate() {
        let first = id + 10 + 3 * k as u32;
        let points = face.map(|p| format!("#{}", id + 2 + p as u32)).join(",");
        text += &format!("#{first}=IFCFACE((#{}));\n#{}=IFCFACEOUTERBOUND(#{},.T.);\n", first + 1, first + 1, first + 2);
        text += &format!("#{}=IFCPOLYLOOP(({points}));\n", first + 2);
        faces.push(format!("#{first}"));
    }
    format!("#{id}=IFCFACETEDBREP(#{});\n#{}=IFCCLOSEDSHELL(({}));\n", id + 1, id + 1, faces.join(",")) + &text
}

/// The length unit `#4`, of which a metre has `unit`.
fn length_unit(unit: f64) -> String {
    let si = |id: u32, prefix: &str| format!("#{id}=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);\n");
    if unit == MILE {
        return format!(
            "#4=IFCCONVERSIONBASEDUNIT(#13,.LENGTHUNIT.,'MILE',#14);\n#13=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
             #14=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({METRES_PER_MILE:?}),#15);\n"
        ) + &si(15, "$");
    }
    si(4, if unit == 1.0 { "$" } else if unit == KILOMETRE { ".KILO." } else { ".MILLI." })
}

/// A model of one proxy, placed at the origin, whose body is item `#item`.
fn model(item: u32, records: &str, unit: f64) -> String {
    let length_unit = length_unit(unit);
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCPROJECT('0Project00000000000001',$,'P',$,$,$,$,(#2),#3);\n\
         #2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);\n\
         #3=IFCUNITASSIGNMENT((#4));\n{length_unit}\
         #5=IFCAXIS2PLACEMENT3D(#6,$,$);\n#6=IFCCARTESIANPOINT((0.,0.,0.));\n#7=IFCDIRECTION((0.,0.,1.));\n\
         #8=IFCLOCALPLACEMENT($,#5);\n\
         #{PRODUCT}=IFCBUILDINGELEMENTPROXY('0Proxy0000000000000001',$,'E',$,$,#8,#11,$,$);\n\
         #11=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));\n\
         #12=IFCSHAPEREPRESENTATION(#2,'Body','SolidModel',(#{item}));\n\
         {records}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// `text`, in metres, with its product placed relative to an `IfcSite` at
/// `at`, turned by `angle` in plan.
fn on_site(text: &str, at: [f64; 3], angle: f64) -> String {
    let product = "#8=IFCLOCALPLACEMENT($,#5);\n";
    assert!(text.contains(product), "the product is placed at the origin");
    let site = format!(
        "#8=IFCLOCALPLACEMENT(#901,#5);\n\
         #900=IFCSITE('0Site00000000000000001',$,'S',$,$,#901,$,$,.ELEMENT.,$,$,$,$,$);\n\
         #901=IFCLOCALPLACEMENT($,#902);\n#902=IFCAXIS2PLACEMENT3D(#903,#7,#904);\n\
         #903=IFCCARTESIANPOINT(({}));\n#904=IFCDIRECTION(({}));\n\
         #905=IFCRELAGGREGATES('0Aggregates00000000001',$,$,$,#1,(#900));\n\
         #906=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Contained000000000001',$,$,$,(#{PRODUCT}),#900);\n",
        list(&at), list(&[angle.cos(), angle.sin(), 0.0]),
    );
    text.replace(product, &site)
}

/// Closed or not, how large and where: world coordinates in f64.
struct Measured {
    rtc: [f64; 3],
    volume: f64,
    vertices: Vec<[f64; 3]>,
    min: [f64; 3],
    max: [f64; 3],
}

fn measure(result: &ProcessingResult) -> Option<Measured> {
    let rtc = result.frame.rtc_offset();
    let rtc = [rtc.0, rtc.1, rtc.2];
    // The frame of a moved site can also be turned.
    let world = |mesh: &MeshData, i: u32| -> [f64; 3] {
        result.frame.to_world(std::array::from_fn(|k| mesh.origin[k] + f64::from(mesh.positions[3 * i as usize + k])))
    };
    let mut vertices = Vec::new();
    for mesh in result.meshes.iter().filter(|m| m.express_id == PRODUCT) {
        vertices.extend(mesh.indices.iter().map(|&i| world(mesh, i)));
    }
    // About a corner of the solid: about the world's origin the terms of the
    // sum are 1e13 times the volume.
    let first = *vertices.first()?;
    let volume = vertices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c]: [[f64; 3]; 3] = std::array::from_fn(|i| std::array::from_fn(|k| t[i][k] - first[k]));
            (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
        })
        .sum();
    let bound = |pick: fn(f64, f64) -> f64| std::array::from_fn(|k| vertices.iter().map(|v| v[k]).reduce(pick).unwrap());
    Some(Measured { rtc, volume, min: bound(f64::min), max: bound(f64::max), vertices })
}

/// Mesh `text` with absolute (`false`) or per-element (`true`) positions. The
/// switch is process-wide, so one case runs at a time.
fn run(text: &str, per_element: bool) -> Option<Measured> {
    static SWITCH: Mutex<()> = Mutex::new(());
    let _held = SWITCH.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    local_frame_set_enabled_override(Some(per_element));
    let result = process(text.as_bytes(), &ProcessingRequest::default(), &mut ());
    local_frame_set_enabled_override(None);
    measure(&result)
}

/// The cases of one test. All of them run before the test fails.
#[derive(Default)]
struct Cases(Vec<String>);

impl Cases {
    fn check(&mut self, name: &str, text: &str, volume: f64, min: [f64; 3], max: [f64; 3]) {
        self.check_within(TOLERANCE, name, text, volume, min, max);
    }

    /// [`Self::check`] with `cubic_metres` allowed for the volume.
    fn check_within(&mut self, cubic_metres: f64, name: &str, text: &str, volume: f64, min: [f64; 3], max: [f64; 3]) {
        for per_element in [false, true] {
            let name = format!("{name}, {} positions", if per_element { "per-element" } else { "absolute" });
            let Some(got) = run(text, per_element) else {
                self.0.push(format!("{name}: no triangles, expected {volume} m3"));
                continue;
            };
            // The comparisons below pass over a NaN.
            if !got.vertices.iter().flatten().all(|c| c.is_finite()) {
                self.0.push(format!("{name}: a vertex is not finite"));
                continue;
            }
            if (got.volume - volume).abs() > cubic_metres {
                self.0.push(format!("{name}: {:.4} m3, expected {volume:.4}", got.volume));
            }
            let miss = (0..3).map(|k| (got.min[k] - min[k]).abs().max((got.max[k] - max[k]).abs())).fold(0.0, f64::max);
            if miss > TOLERANCE {
                self.0.push(format!("{name}: spans {:?} to {:?}, off by {miss:.4} m", got.min, got.max));
            }
        }
    }

    /// `ring` extruded by 3 m at `at`, whichever record carries `at`.
    fn wall(&mut self, name: &str, text: &str, ring: &[[f64; 2]], at: [f64; 3], volume: f64) {
        self.wall_within(TOLERANCE, name, text, ring, at, volume);
    }

    /// [`Self::wall`] with `cubic_metres` allowed for the volume.
    fn wall_within(&mut self, cubic_metres: f64, name: &str, text: &str, ring: &[[f64; 2]], at: [f64; 3], volume: f64) {
        let side = |axis: usize, pick: fn(f64, f64) -> f64| ring.iter().map(|p| p[axis]).reduce(pick).unwrap() + at[axis];
        let min = [side(0, f64::min), side(1, f64::min), at[2]];
        let max = [side(0, f64::max), side(1, f64::max), at[2] + 3.0];
        self.check_within(cubic_metres, name, text, volume, min, max);
    }

    /// The corners of [`window`] in a wall `thick` deep, moved by `place`.
    fn window_corners(&mut self, name: &str, text: &str, thick: f64, place: impl Fn([f64; 3]) -> [f64; 3]) {
        for per_element in [false, true] {
            let corners = run(text, per_element).map(|m| m.vertices).unwrap_or_default();
            for (x, z) in [(2.0, 1.0), (3.0, 1.0), (2.0, 2.0), (3.0, 2.0)] {
                for y in [0.0, thick] {
                    let corner = place([x, y, z]);
                    let found = corners.iter().any(|v| (0..3).all(|k| (v[k] - corner[k]).abs() < TOLERANCE));
                    if !found {
                        self.0.push(format!("{name}: no corner of the window at ({x}, {y}, {z})"));
                    }
                }
            }
        }
    }

    /// The same curved solid near the origin and at `at`: equal volumes, and
    /// extents that differ by `at`.
    fn same_as_near(&mut self, name: &str, solid: impl Fn([f64; 3]) -> String, at: [f64; 3], about: f64) {
        let near = run(&model(20, &solid([0.0; 3]), 1.0), false).expect("the solid at the origin");
        assert!((near.volume - about).abs() < 0.05 * about, "{name}: {} m3 at the origin, about {about} expected", near.volume);
        let shift = |p: [f64; 3]| std::array::from_fn(|k| p[k] + at[k]);
        self.check(name, &model(20, &solid(at), 1.0), near.volume, shift(near.min), shift(near.max));
    }

    fn finish(self) {
        assert!(self.0.is_empty(), "{} wrong:\n  {}", self.0.len(), self.0.join("\n  "));
    }
}

fn flat(at: [f64; 3]) -> [f64; 3] {
    [at[0], at[1], 0.0]
}

/// `#id = IfcOpeningElement` of a 1 x 1 m window, 2 m along the wall and 1 m up.
fn window(id: u32, in_position: bool, at: [f64; 3]) -> String {
    let ring = rect(2.0, -1.0, 1.0, 2.0);
    let sill = [0.0, 0.0, at[2] + 1.0];
    let solid = if in_position {
        extrusion(id + 10, &ring, [at[0], at[1], sill[2]], 1.0, 1.0)
    } else {
        extrusion(id + 10, &moved(&ring, at), sill, 1.0, 1.0)
    };
    opening(id, &solid)
}

/// `#id = IfcOpeningElement` of the product, whose body is item `#id + 10` in
/// `solid`.
fn opening(id: u32, solid: &str) -> String {
    format!(
        "#{id}=IFCOPENINGELEMENT('0Opening00000000000001',$,'O',$,$,#8,#{shape},$,.OPENING.);\n\
         #{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{body}));\n\
         #{body}=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#{item}));\n\
         #{voids}=IFCRELVOIDSELEMENT('0Voids0000000000000001',$,$,$,#{PRODUCT},#{id});\n{solid}",
        shape = id + 1, body = id + 2, voids = id + 3, item = id + 10,
    )
}

#[path = "extrusion_survey_coordinates/solids.rs"]
mod solids;
#[path = "extrusion_survey_coordinates/cuts.rs"]
mod cuts;
#[path = "extrusion_survey_coordinates/moved_site.rs"]
mod moved_site;
