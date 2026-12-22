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

#[test]
fn a_wall_with_a_survey_position_keeps_its_size() {
    let mut cases = Cases::default();
    let (thick, thin) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.2));
    let slanted = turned(&thick, 0.5);
    let mut wall = |name: &str, ring: &[[f64; 2]], at: [f64; 3], unit: f64, volume: f64| {
        cases.wall(name, &model(20, &extrusion(20, ring, at, 3.0, unit), unit), ring, at, volume);
    };
    wall("Swiss grid, m", &thick, SWISS, 1.0, 4.5);
    wall("Swiss grid, mm", &thick, SWISS, 1000.0, 4.5);
    wall("Swiss grid, turned", &slanted, SWISS, 1.0, 4.5);
    wall("UTM, 0.3 m", &thick, UTM, 1.0, 4.5);
    wall("UTM, 0.3 m, mm", &thick, UTM, 1000.0, 4.5);
    wall("UTM, 0.2 m", &thin, UTM, 1.0, 3.0);
    for at in NEARER {
        wall(&format!("{} km", at[0] / 1000.0), &slanted, at, 1.0, 4.5);
    }
    cases.finish();
}

#[test]
fn a_wall_with_a_survey_profile_keeps_its_size() {
    let mut cases = Cases::default();
    let (thick, thin) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.2));
    let slanted = turned(&thick, 0.5);
    let mut wall = |name: &str, ring: &[[f64; 2]], at: [f64; 3], unit: f64, volume: f64| {
        let at = flat(at);
        cases.wall(name, &model(20, &extrusion(20, &moved(ring, at), [0.0; 3], 3.0, unit), unit), ring, at, volume);
        // The model itself is small here: no RTC offset is involved.
        let back = at.map(|v| -v);
        let text = model(20, &extrusion(20, &moved(ring, at), back, 3.0, unit), unit);
        cases.wall(&format!("{name}, Position back at the origin"), &text, ring, [0.0; 3], volume);
    };
    wall("Swiss grid, m", &thick, SWISS, 1.0, 4.5);
    wall("Swiss grid, mm", &thick, SWISS, 1000.0, 4.5);
    wall("Swiss grid, turned", &slanted, SWISS, 1.0, 4.5);
    wall("UTM, 0.3 m", &thick, UTM, 1.0, 4.5);
    wall("UTM, 0.2 m", &thin, UTM, 1.0, 3.0);
    for at in NEARER {
        wall(&format!("{} km", at[0] / 1000.0), &slanted, at, 1.0, 4.5);
    }
    cases.finish();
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
    format!(
        "#{id}=IFCOPENINGELEMENT('0Opening00000000000001',$,'O',$,$,#8,#{shape},$,.OPENING.);\n\
         #{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{body}));\n\
         #{body}=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#{item}));\n\
         #{voids}=IFCRELVOIDSELEMENT('0Voids0000000000000001',$,$,$,#{PRODUCT},#{id});\n{solid}",
        shape = id + 1, body = id + 2, voids = id + 3, item = id + 10,
    )
}

#[test]
fn a_window_in_a_survey_wall_is_cut_where_it_is_drawn() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for wall_in_position in [true, false] {
            for window_in_position in [true, false] {
                let wall = if wall_in_position {
                    extrusion(20, &ring, at, 3.0, 1.0)
                } else {
                    extrusion(20, &moved(&ring, at), [0.0, 0.0, at[2]], 3.0, 1.0)
                };
                let text = model(20, &(wall + &window(EXTRA, window_in_position, at)), 1.0);
                let how = |position| if position { "Position" } else { "profile" };
                let name = format!("{grid}, wall by {}, window by {}", how(wall_in_position), how(window_in_position));
                cases.wall(&name, &text, &ring, at, 4.2);
                cases.window_corners(&name, &text, 0.3, |p| std::array::from_fn(|k| at[k] + p[k]));
            }
        }
    }
    cases.finish();
}

#[test]
fn a_tapered_extrusion_with_survey_coordinates_keeps_its_size() {
    let mut cases = Cases::default();
    // From 5 x 0.3 to 5 x 0.1 over 3 m: 3 * (1.5 + 1.0 + 0.5) / 3.
    let (start, end) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.1));
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for in_position in [true, false] {
            let (position, by) = if in_position { (at, [0.0; 3]) } else { ([0.0, 0.0, at[2]], at) };
            let records = format!("#20=IFCEXTRUDEDAREASOLIDTAPERED(#23,#21,#7,3.,#{EXTRA});\n")
                + &placement(21, position, 1.0)
                + &profile(23, &moved(&start, by), 1.0)
                + &profile(EXTRA, &moved(&end, by), 1.0);
            let name = format!("{grid}, by {}", if in_position { "Position" } else { "profile" });
            cases.wall(&name, &model(20, &records, 1.0), &start, at, 3.0);
        }
    }
    cases.finish();
}

#[test]
fn a_revolved_solid_and_a_swept_disk_with_survey_coordinates_keep_their_size() {
    let mut cases = Cases::default();
    // A 0.3 x 0.3 bar, 2 m from the axis, a quarter turn about y.
    let ring = rect(2.0, 0.0, 0.3, 0.3);
    let revolved = |position: [f64; 3], drawn: [f64; 3]| {
        format!("#20=IFCREVOLVEDAREASOLID(#23,#21,#{EXTRA},1.5707963267948966);\n")
            + &format!("#{EXTRA}=IFCAXIS1PLACEMENT(#501,#502);\n#501=IFCCARTESIANPOINT(({}));\n#502=IFCDIRECTION((0.,1.,0.));\n", list(&drawn))
            + &placement(21, position, 1.0)
            + &profile(23, &moved(&ring, drawn), 1.0)
    };
    let disk = |at: [f64; 3]| {
        let points: [[f64; 3]; 3] = [[0.0, 0.0, 0.0], [3.0, 0.0, 0.0], [3.0, 2.0, 1.0]];
        points.iter().enumerate().fold(
            "#20=IFCSWEPTDISKSOLID(#21,0.05,$,$,$);\n#21=IFCPOLYLINE((#22,#23,#24));\n".to_string(),
            |text, (k, p)| {
                let p: [f64; 3] = std::array::from_fn(|c| p[c] + at[c]);
                text + &format!("#{}=IFCCARTESIANPOINT(({}));\n", 22 + k, list(&p))
            },
        )
    };
    let quarter = std::f64::consts::FRAC_PI_2;
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        cases.same_as_near(&format!("{grid}, revolved, by Position"), |at| revolved(at, [0.0; 3]), at, 0.09 * 2.15 * quarter);
        cases.same_as_near(&format!("{grid}, revolved, by profile"), |at| revolved([0.0; 3], at), flat(at), 0.09 * 2.15 * quarter);
        let length = 3.0 + 5.0_f64.sqrt();
        cases.same_as_near(&format!("{grid}, swept disk"), disk, at, 0.0025 * std::f64::consts::PI * length);
    }
    cases.finish();
}

#[test]
fn a_mapped_wall_with_a_survey_position_keeps_its_size() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for angle in [0.0, 0.5] {
            let (s, c) = f64::sin_cos(angle);
            let records = format!(
                "#{EXTRA}=IFCMAPPEDITEM(#501,#504);\n#501=IFCREPRESENTATIONMAP(#5,#502);\n\
                 #502=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#20));\n\
                 #504=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#505,#506,#6,1.,#7);\n\
                 #505=IFCDIRECTION(({}));\n#506=IFCDIRECTION(({}));\n",
                list(&[c, s, 0.0]), list(&[-s, c, 0.0]),
            ) + &extrusion(20, &ring, at, 3.0, 1.0);
            // The operator turns the wall about the origin, 2,860 km away.
            let world = turned(&moved(&ring, at), angle);
            let text = model(EXTRA, &records, 1.0);
            cases.wall(&format!("{grid}, turned by {angle}"), &text, &world, [0.0, 0.0, at[2]], 4.5);
        }
    }
    cases.finish();
}

#[test]
fn a_boolean_of_survey_solids_keeps_its_size() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for in_position in [true, false] {
            let how = if in_position { "Position" } else { "profile" };
            let (position, by) = if in_position { (at, [0.0; 3]) } else { ([0.0, 0.0, at[2]], at) };
            let wall = extrusion(20, &moved(&ring, by), position, 3.0, 1.0);

            let clipped = format!(
                "#{EXTRA}=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#20,#501);\n\
                 #501=IFCHALFSPACESOLID(#502,.F.);\n#502=IFCPLANE(#503);\n"
            ) + &placement(503, [at[0], at[1], at[2] + 2.0], 1.0) + &wall;
            let max = [at[0] + 5.0, at[1] + 0.3, at[2] + 2.0];
            cases.check(&format!("{grid}, clipped at 2 m, by {how}"), &model(EXTRA, &clipped, 1.0), 3.0, at, max);

            let block = extrusion(600, &moved(&rect(2.0, -1.0, 1.0, 2.0), by), [position[0], position[1], at[2] + 1.0], 1.0, 1.0);
            let holed = format!("#{EXTRA}=IFCBOOLEANRESULT(.DIFFERENCE.,#20,#600);\n") + &wall + &block;
            cases.wall(&format!("{grid}, minus a block, by {how}"), &model(EXTRA, &holed, 1.0), &ring, at, 4.2);
        }
    }
    cases.finish();
}

/// Sites that are moved while the solids on them hold survey coordinates of
/// their own: only a height, a height and a turn, a shift in plan as well.
const SITES: [([f64; 3], f64); 3] =
    [([0.0, 0.0, 400.0], 0.0), ([0.0, 0.0, 400.0], 0.5), ([120.0, -80.0, 400.0], 0.5)];

/// The native pipeline takes a moved site as the frame of the model, which
/// leaves such a solid as far from the origin of that frame as it was.
#[test]
fn a_survey_wall_on_a_moved_site_keeps_its_size() {
    let mut cases = Cases::default();
    let (thick, thin) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.2));
    let walls = [("Swiss grid", &thick, SWISS, 4.5), ("UTM, 0.3 m", &thick, UTM, 4.5), ("UTM, 0.2 m", &thin, UTM, 3.0),
        ("20 km", &thick, NEARER[0], 4.5), ("100 km", &thick, NEARER[1], 4.5)];
    for (site, angle) in SITES {
        for (grid, ring, at, volume) in walls {
            let drawn = moved(ring, at);
            let world = turned(&drawn, angle);
            let lowest = [site[0], site[1], site[2] + at[2]];
            let name = format!("{grid}, site at {site:?} turned by {angle}");
            let text = model(20, &extrusion(20, ring, at, 3.0, 1.0), 1.0);
            cases.wall(&format!("{name}, by Position"), &on_site(&text, site, angle), &world, lowest, volume);
            let text = model(20, &extrusion(20, &drawn, [0.0, 0.0, at[2]], 3.0, 1.0), 1.0);
            cases.wall(&format!("{name}, by profile"), &on_site(&text, site, angle), &world, lowest, volume);
        }
    }
    cases.finish();
}

#[test]
fn a_window_in_a_survey_wall_on_a_moved_site_is_cut_where_it_is_drawn() {
    let mut cases = Cases::default();
    // The 0.2 m wall in UTM has no thickness on the f32 grid there.
    for (grid, thick, at) in [("Swiss grid", 0.3, SWISS), ("UTM", 0.3, UTM), ("UTM", 0.2, UTM)] {
        let ring = rect(0.0, 0.0, 5.0, thick);
        for (site, angle) in SITES {
            let text = model(20, &(extrusion(20, &ring, at, 3.0, 1.0) + &window(EXTRA, true, at)), 1.0);
            let text = on_site(&text, site, angle);
            let name = format!("{grid}, {thick} m, site at {site:?} turned by {angle}");
            let lowest = [site[0], site[1], site[2] + at[2]];
            let world = turned(&moved(&ring, at), angle);
            cases.wall_within(CUT_TOLERANCE, &name, &text, &world, lowest, thick * (5.0 * 3.0 - 1.0));
            cases.window_corners(&name, &text, thick, |p| {
                let [x, y] = turned(&[[at[0] + p[0], at[1] + p[1]]], angle)[0];
                [site[0] + x, site[1] + y, lowest[2] + p[2]]
            });
        }
    }
    cases.finish();
}

#[test]
fn other_survey_solids_on_a_moved_site_keep_their_size() {
    let mut cases = Cases::default();
    let (ring, end) = (rect(0.0, 0.0, 5.0, 0.3), rect(0.0, 0.0, 5.0, 0.1));
    for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
        for (site, angle) in SITES {
            let world = turned(&moved(&ring, at), angle);
            let lowest = [site[0], site[1], site[2] + at[2]];
            let mut solid = |kind: &str, item: u32, records: String, volume: f64| {
                let name = format!("{grid}, {kind}, site at {site:?} turned by {angle}");
                cases.wall(&name, &on_site(&model(item, &records, 1.0), site, angle), &world, lowest, volume);
            };
            let position = placement(21, at, 1.0);
            solid("block", 20, format!("#20=IFCBLOCK(#21,5.,0.3,3.);\n{position}"), 4.5);
            let tapered = format!("#20=IFCEXTRUDEDAREASOLIDTAPERED(#23,#21,#7,3.,#{EXTRA});\n{position}")
                + &profile(23, &ring, 1.0)
                + &profile(EXTRA, &end, 1.0);
            solid("tapered", 20, tapered, 3.0);
            // The whole wall, minus a block 1 m wide and high through it.
            let block = extrusion(600, &rect(2.0, -1.0, 1.0, 2.0), [at[0], at[1], at[2] + 1.0], 1.0, 1.0);
            let holed = format!("#{EXTRA}=IFCBOOLEANRESULT(.DIFFERENCE.,#20,#600);\n")
                + &extrusion(20, &ring, at, 3.0, 1.0)
                + &block;
            solid("boolean", EXTRA, holed, 4.2);
        }
    }
    cases.finish();
}

/// Items that list their vertices are read by the same rule.
#[test]
fn listed_survey_bodies_on_a_moved_site_keep_their_size() {
    let mut cases = Cases::default();
    for (grid, thick, at) in [("Swiss grid", 0.3, SWISS), ("UTM", 0.3, UTM), ("UTM", 0.2, UTM), ("20 km", 0.3, NEARER[0])] {
        let ring = rect(0.0, 0.0, 5.0, thick);
        for (site, angle) in SITES {
            let world = turned(&moved(&ring, at), angle);
            let lowest = [site[0], site[1], site[2] + at[2]];
            for (kind, records) in [("face set", face_set(20, &ring, at, 3.0)), ("brep", brep(20, &ring, at, 3.0))] {
                let name = format!("{grid}, {thick} m, {kind}, site at {site:?} turned by {angle}");
                cases.wall(&name, &on_site(&model(20, &records, 1.0), site, angle), &world, lowest, 15.0 * thick);
            }
        }
    }
    cases.finish();
}

/// In a unit longer than a metre a survey coordinate is a small number:
/// 2,600 km, 3,355 miles. The f32 grid there is as coarse as it is in metres.
#[test]
fn a_survey_wall_in_a_large_unit_keeps_its_size() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    for (name, unit) in [("km", KILOMETRE), ("miles", MILE)] {
        cases.wall(&format!("{name}, near the origin"), &model(20, &extrusion(20, &ring, [0.0; 3], 3.0, unit), unit), &ring, [0.0; 3], 4.5);
        for (grid, at) in [("Swiss grid", SWISS), ("UTM", UTM)] {
            let text = model(20, &extrusion(20, &ring, at, 3.0, unit), unit);
            cases.wall(&format!("{grid}, {name}, by Position"), &text, &ring, at, 4.5);
            let at = flat(at);
            let text = model(20, &extrusion(20, &moved(&ring, at), [0.0; 3], 3.0, unit), unit);
            cases.wall(&format!("{grid}, {name}, by profile"), &text, &ring, at, 4.5);
            let text = model(20, &extrusion(20, &moved(&ring, at), at.map(|v| -v), 3.0, unit), unit);
            cases.wall(&format!("{grid}, {name}, by profile, Position back at the origin"), &text, &ring, [0.0; 3], 4.5);
        }
    }
    cases.finish();
}

/// The control: near the origin nothing of the above applies.
#[test]
fn walls_near_the_origin_are_measured_exactly() {
    let mut cases = Cases::default();
    let ring = rect(0.0, 0.0, 5.0, 0.3);
    cases.wall("m", &model(20, &extrusion(20, &ring, [0.0; 3], 3.0, 1.0), 1.0), &ring, [0.0; 3], 4.5);
    cases.wall("mm", &model(20, &extrusion(20, &ring, [0.0; 3], 3.0, 1000.0), 1000.0), &ring, [0.0; 3], 4.5);
    let cut = extrusion(20, &ring, [0.0; 3], 3.0, 1.0) + &window(EXTRA, true, [0.0; 3]);
    cases.wall("with a window", &model(20, &cut, 1.0), &ring, [0.0; 3], 4.2);
    let site = [120.0, -80.0, 400.0];
    cases.wall("with a window, on a moved site", &on_site(&model(20, &cut, 1.0), site, 0.0), &ring, site, 4.2);
    cases.finish();
}

/// A 2 km deck drawn from the origin has its profile centre beyond 1 km. That
/// is an ordinary model: neither its frame nor a vertex may move.
#[test]
fn a_long_deck_keeps_the_frame_of_its_model() {
    let deck = "#20=IFCEXTRUDEDAREASOLID(#23,$,#7,1.);\n#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,#24,2025.,28.);\n\
                #24=IFCAXIS2PLACEMENT2D(#25,$);\n#25=IFCCARTESIANPOINT((1012.5,0.));\n";
    let text = model(20, deck, 1.0);
    assert_eq!(run(&text, false).expect("the deck").rtc, [0.0; 3]);
    let mut cases = Cases::default();
    cases.check("deck", &text, 2025.0 * 28.0, [0.0, -14.0, 0.0], [2025.0, 14.0, 1.0]);
    cases.finish();
}
