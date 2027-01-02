// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The model offset is sampled only from elements whose own `IfcProject` has a
//! usable length unit, each read in that project's units (#13918, #14634).

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::GeometryRouter;
use ifc_lite_processing::{process, Batching, MeshFrame, ProcessingRequest, ProcessingResult};
use std::collections::HashSet;
use std::fmt::Write;
use std::sync::Arc;

const METRE: &str = "IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)";
const MILLI: &str = "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)";
/// A length unit with a nonzero offset has no scale to metres (#15457).
const REFUSED: &str = "IFCCONVERSIONBASEDUNITWITHOFFSET(#1,.LENGTHUNIT.,'YARD',#3,10.)";
const NORTH: f64 = 4_500_000.0;

/// One project with a storey and 2 x 1 x 3 m walls at the given eastings.
struct Project<'a> {
    /// Express id of the project; its other records follow it.
    id: u32,
    unit: &'a str,
    /// File units per metre.
    per_metre: f64,
    /// Easting of an `IfcSite` between the project and the storey, in metres.
    site: Option<f64>,
    /// Eastings of the walls in metres, relative to the site.
    walls: &'a [f64],
    north: f64,
}

impl<'a> Project<'a> {
    fn new(id: u32, unit: &'a str, walls: &'a [f64]) -> Self {
        let per_metre = if unit == MILLI { 1000.0 } else { 1.0 };
        Self {
            id,
            unit,
            per_metre,
            site: None,
            walls,
            north: NORTH,
        }
    }

    fn wall_id(&self, index: usize) -> u32 {
        self.id + 20 + 10 * index as u32
    }

    fn write(&self, out: &mut String) {
        let p = self.id;
        let n = |metres: f64| format!("{:?}", metres * self.per_metre);
        let id = |offset: u32| p + offset;
        writeln!(out, "#{}={};", id(1), self.unit).unwrap();
        writeln!(out, "#{}=IFCUNITASSIGNMENT((#{}));", id(2), id(1)).unwrap();
        writeln!(
            out,
            "#{}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);",
            id(3)
        )
        .unwrap();
        writeln!(
            out,
            "#{p}=IFCPROJECT('{p:022}',$,'P',$,$,$,$,(#{}),#{});",
            id(3),
            id(2)
        )
        .unwrap();
        let (parent, storey_base) = match self.site {
            Some(east) => {
                writeln!(
                    out,
                    "#{}=IFCCARTESIANPOINT(({},{},0.));",
                    id(11),
                    n(east),
                    n(NORTH)
                )
                .unwrap();
                writeln!(out, "#{}=IFCAXIS2PLACEMENT3D(#{},$,$);", id(12), id(11)).unwrap();
                writeln!(out, "#{}=IFCLOCALPLACEMENT($,#{});", id(13), id(12)).unwrap();
                writeln!(
                    out,
                    "#{0}=IFCSITE('{0:022}',$,'Site',$,$,#{1},$,$,.ELEMENT.,$,$,$,$,$);",
                    id(14),
                    id(13)
                )
                .unwrap();
                writeln!(
                    out,
                    "#{0}=IFCRELAGGREGATES('{0:022}',$,$,$,#{p},(#{1}));",
                    id(15),
                    id(14)
                )
                .unwrap();
                (id(14), format!("#{}", id(13)))
            }
            None => (p, "$".to_string()),
        };
        writeln!(out, "#{}=IFCLOCALPLACEMENT({storey_base},#5);", id(4)).unwrap();
        writeln!(
            out,
            "#{0}=IFCBUILDINGSTOREY('{0:022}',$,'S',$,$,#{1},$,$,.ELEMENT.,0.);",
            id(5),
            id(4)
        )
        .unwrap();
        writeln!(
            out,
            "#{0}=IFCRELAGGREGATES('{0:022}',$,$,$,#{parent},(#{1}));",
            id(6),
            id(5)
        )
        .unwrap();
        writeln!(
            out,
            "#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#8,{},{});",
            id(7),
            n(2.0),
            n(1.0)
        )
        .unwrap();
        writeln!(
            out,
            "#{}=IFCEXTRUDEDAREASOLID(#{},#5,#6,{});",
            id(8),
            id(7),
            n(3.0)
        )
        .unwrap();
        writeln!(
            out,
            "#{}=IFCSHAPEREPRESENTATION(#{},'Body','SweptSolid',(#{}));",
            id(9),
            id(3),
            id(8)
        )
        .unwrap();
        let mut contained = Vec::new();
        for (index, &east) in self.walls.iter().enumerate() {
            let w = self.wall_id(index);
            writeln!(
                out,
                "#{}=IFCCARTESIANPOINT(({},{},0.));",
                w + 1,
                n(east),
                n(self.north)
            )
            .unwrap();
            writeln!(out, "#{}=IFCAXIS2PLACEMENT3D(#{},$,$);", w + 2, w + 1).unwrap();
            writeln!(out, "#{}=IFCLOCALPLACEMENT(#{},#{});", w + 3, id(4), w + 2).unwrap();
            writeln!(
                out,
                "#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));",
                w + 4,
                id(9)
            )
            .unwrap();
            writeln!(
                out,
                "#{w}=IFCWALL('{w:022}',$,'W',$,$,#{},#{},$,$);",
                w + 3,
                w + 4
            )
            .unwrap();
            contained.push(format!("#{w}"));
        }
        writeln!(
            out,
            "#{0}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{0:022}',$,$,$,({1}),#{2});",
            id(10),
            contained.join(","),
            id(5)
        )
        .unwrap();
    }
}

fn step(projects: &[Project]) -> String {
    let mut out = String::from(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('per-project-rtc.ifc','2026-12-31T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#2);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCDIRECTION((0.,0.,1.));
#7=IFCCARTESIANPOINT((0.,0.));
#8=IFCAXIS2PLACEMENT2D(#7,$);
",
    );
    for project in projects {
        project.write(&mut out);
    }
    out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    out
}

/// The full pass, after checking that neither priority sorting nor an id
/// filter (which both sample a saved copy of the job list) moves the frame.
fn run(ifc: &str) -> ProcessingResult {
    let full = process(ifc.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let sorted = ProcessingRequest::default().batching(Batching::new(1, 10).fast_first(true));
    let none_selected = ProcessingRequest::full_pass().ids(Some(Arc::new(HashSet::new())));
    for (name, request) in [("fast_first", sorted), ("ids", none_selected)] {
        assert_eq!(
            process(ifc.as_bytes(), &request, &mut ()).frame,
            full.frame,
            "{name}"
        );
    }
    full
}

fn assert_offset(frame: MeshFrame, east: f64, north: f64, name: &str) {
    let MeshFrame::ModelRtc { anchor } = frame else {
        panic!("{name}: expected an offset, got {frame:?}")
    };
    let off = (anchor.0 - east)
        .abs()
        .max((anchor.1 - north).abs())
        .max(anchor.2.abs());
    assert!(
        off < 1e-3,
        "{name}: expected ({east}, {north}, 0), got {anchor:?}"
    );
}

/// The wall is drawn near the frame origin, at its true size and place.
fn assert_wall(result: &ProcessingResult, id: u32, east: f64, north: f64) {
    let mesh = result
        .meshes
        .iter()
        .find(|m| m.express_id == id)
        .unwrap_or_else(|| panic!("no mesh #{id}"));
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for vertex in mesh.positions.chunks_exact(3) {
        for axis in 0..3 {
            let v = f64::from(vertex[axis]) + mesh.origin[axis];
            min[axis] = min[axis].min(v);
            max[axis] = max[axis].max(v);
        }
    }
    assert!(
        min.iter().chain(&max).all(|v| v.abs() < 1000.0),
        "#{id} is far from the frame origin: {min:?} {max:?}"
    );
    for (axis, size) in [2.0, 1.0, 3.0].into_iter().enumerate() {
        assert!(
            (max[axis] - min[axis] - size).abs() < 1e-3,
            "#{id} axis {axis}: {min:?} {max:?}"
        );
    }
    let centre = result
        .frame
        .to_world(std::array::from_fn(|axis| (min[axis] + max[axis]) * 0.5));
    for (got, want) in centre.into_iter().zip([east, north, 1.5]) {
        assert!(
            (got - want).abs() < 1e-3,
            "#{id}: centre {centre:?}, expected ({east}, {north}, 1.5)"
        );
    }
}

/// The verdict of the whole-file detector, in one scale for all elements.
fn whole_file_frame(ifc: &str, scale: f64) -> MeshFrame {
    let mut decoder = EntityDecoder::with_index(ifc, build_entity_index(ifc)).with_strict_reals();
    decoder.seed_unit_scales(scale, 1.0);
    let verdict =
        GeometryRouter::with_scale(scale).detect_rtc_offset_for_file(ifc.as_bytes(), &mut decoder);
    MeshFrame::select(None, verdict)
}

#[test]
fn metre_and_millimetre_projects_sample_in_their_own_units_13918() {
    // The median of the three walls is 600010 m, in the project with two.
    for (first, second) in [(METRE, MILLI), (MILLI, METRE)] {
        let one = Project::new(1000, first, &[600_000.0]);
        let two = Project::new(2000, second, &[600_010.0, 600_020.0]);
        let result = run(&step(&[one, two]));
        assert_offset(result.frame, 600_010.0, NORTH, first);
        assert_wall(&result, 1020, 600_000.0, NORTH);
        assert_wall(&result, 2020, 600_010.0, NORTH);
        assert_wall(&result, 2030, 600_020.0, NORTH);
    }
}

#[test]
fn a_later_project_near_the_origin_in_millimetres_needs_no_offset_13918() {
    // 5000 mm read as metres would be past the 1 km limit.
    let one = Project {
        north: 0.0,
        ..Project::new(1000, METRE, &[0.0])
    };
    let two = Project {
        north: 0.0,
        ..Project::new(2000, MILLI, &[5.0, 10.0])
    };
    let result = run(&step(&[one, two]));
    assert_eq!(result.frame, MeshFrame::RawIfc);
    assert_wall(&result, 2030, 10.0, 0.0);
}

#[test]
fn a_refused_project_gives_no_sample_and_the_valid_one_keeps_its_offset_13918() {
    // The refused walls are the majority and far from the valid ones.
    let far = [7_000_000.0, 7_000_010.0, 7_000_020.0];
    for valid_unit in [METRE, MILLI] {
        for refused_first in [true, false] {
            let name = format!("{valid_unit} refused_first={refused_first}");
            let (refused_id, valid_id) = if refused_first {
                (1000, 2000)
            } else {
                (2000, 1000)
            };
            let refused = Project::new(refused_id, REFUSED, &far);
            let valid = Project::new(valid_id, valid_unit, &[600_000.0, 600_010.0]);
            let projects = if refused_first {
                [refused, valid]
            } else {
                [valid, refused]
            };
            let result = run(&step(&projects));
            assert_offset(result.frame, 600_010.0, NORTH, &name);
            assert_eq!(result.stats.refused_input_elements, 3, "{name}");
            assert_eq!(
                result.meshes.len(),
                2,
                "{name}: a refused project draws nothing"
            );
            assert_wall(&result, valid_id + 20, 600_000.0, NORTH);
            assert_wall(&result, valid_id + 30, 600_010.0, NORTH);
        }
    }
}

#[test]
fn refused_coordinates_never_move_the_model_13918() {
    let far = [7_000_000.0, 7_000_010.0];
    // Next to a valid project near the origin.
    let near = Project {
        north: 0.0,
        ..Project::new(1000, METRE, &[0.0])
    };
    let result = run(&step(&[near, Project::new(2000, REFUSED, &far)]));
    assert_eq!(result.frame, MeshFrame::RawIfc);
    assert_wall(&result, 1020, 0.0, 0.0);
    // Next to a valid project with no sample at all: the point scan that
    // backs up the sampler cannot tell whose points it reads.
    let bare = step(&[
        Project::new(1000, METRE, &[0.0]),
        Project::new(2000, REFUSED, &far),
    ])
    .replace(",#1023,#1024,$,$);", ",#1023,$,$,$);");
    assert_eq!(run(&bare).frame, MeshFrame::RawIfc);
    // Alone in the file.
    let alone = run(&step(&[Project::new(1000, REFUSED, &far)]));
    assert_eq!(alone.frame, MeshFrame::RawIfc);
    assert!(alone.meshes.is_empty());
}

#[test]
fn a_later_projects_site_is_placed_in_its_own_units_13918() {
    // The only IfcSite, and so the site the frame follows, is the second project's.
    let site_model = |unit: &str| {
        let one = Project::new(1000, METRE, &[600_000.0]);
        let two = Project {
            site: Some(600_000.0),
            north: 0.0,
            ..Project::new(2000, unit, &[10.0])
        };
        run(&step(&[one, two]))
    };
    let result = site_model(MILLI);
    assert!(
        matches!(result.frame, MeshFrame::SiteLocal { .. }),
        "{:?}",
        result.frame
    );
    let (east, north, _) = result.frame.rtc_offset();
    assert!(
        (east - 600_000.0).abs() < 1e-3 && (north - NORTH).abs() < 1e-3,
        "({east}, {north})"
    );
    assert_wall(&result, 1020, 600_000.0, NORTH);
    assert_wall(&result, 2020, 600_010.0, NORTH);
    // A refused site has no place in metres: the valid wall decides.
    let refused = site_model(REFUSED);
    assert_eq!(refused.site_transform, None);
    assert_offset(refused.frame, 600_000.0, NORTH, "refused site");
}

#[test]
fn files_in_one_unit_keep_the_whole_file_offset_13918() {
    let far = [600_000.0, 600_010.0, 600_020.0];
    for (unit, scale) in [(METRE, 1.0), (MILLI, 0.001)] {
        let single = step(&[Project::new(1000, unit, &far)]);
        let result = run(&single);
        assert_eq!(
            result.frame,
            whole_file_frame(&single, scale),
            "{unit}: one project"
        );
        assert_offset(result.frame, 600_010.0, NORTH, unit);
        assert_wall(&result, 1020, 600_000.0, NORTH);

        let same = step(&[
            Project::new(1000, unit, &far[..1]),
            Project::new(2000, unit, &far[1..]),
        ]);
        assert_eq!(
            run(&same).frame,
            whole_file_frame(&same, scale),
            "{unit}: two projects"
        );

        let near = Project {
            north: 0.0,
            ..Project::new(1000, unit, &[0.0, 5.0])
        };
        assert_eq!(
            run(&step(&[near])).frame,
            MeshFrame::RawIfc,
            "{unit}: near the origin"
        );
    }
}
