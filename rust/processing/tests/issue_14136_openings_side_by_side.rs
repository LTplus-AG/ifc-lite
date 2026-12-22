// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14136: a slab with many openings close together must stay closed.
//!
//! The openings lie 0.5 mm apart, so the opening union takes all of them as one
//! cluster and merges them before cutting. The union leaves clusters that cost
//! too much to merge to the exact cuts. When that limit was set too low, this
//! slab lost its merge and came out with 79 open edges, at the right volume.

use ifc_lite_processing::{process_geometry, MeshData};
use ifc_lite_testkit::{mesh::signed_volume, step_file};
use std::collections::HashMap;
use std::f64::consts::TAU;

const OPENINGS: usize = 96;
/// Corners and radius of one opening, and the distance between two centres.
const CORNERS: usize = 8;
const RADIUS: f64 = 0.05;
const PITCH: f64 = 2.0 * RADIUS + 0.0005;
/// Concrete between the outermost openings and the edge of the slab.
const MARGIN: f64 = 0.05;
const THICKNESS: f64 = 0.2;

/// DATA lines of a STEP file, numbered from #1.
#[derive(Default)]
struct Lines(Vec<String>);

impl Lines {
    /// Append one entity and return its reference, such as `#12`.
    fn add(&mut self, entity: &str) -> String {
        let id = format!("#{}", self.0.len() + 1);
        self.0.push(format!("{id}={entity};"));
        id
    }

    fn point(&mut self, coordinates: &[f64]) -> String {
        let text: Vec<String> = coordinates.iter().map(|c| format!("{c:.9}")).collect();
        self.add(&format!("IFCCARTESIANPOINT(({}))", text.join(",")))
    }

    /// A placement at height `z` with the world's axes.
    fn frame(&mut self, z: f64) -> String {
        let origin = self.point(&[0.0, 0.0, z]);
        self.add(&format!("IFCAXIS2PLACEMENT3D({origin},$,$)"))
    }

    fn body(&mut self, context: &str, kind: &str, item: &str) -> String {
        let shape = self.add(&format!("IFCSHAPEREPRESENTATION({context},'Body','{kind}',({item}))"));
        self.add(&format!("IFCPRODUCTDEFINITIONSHAPE($,$,({shape}))"))
    }

    /// A box from the origin to `size` as a faceted B-rep.
    fn faceted_box(&mut self, size: [f64; 3]) -> String {
        let [l, w, h] = size;
        let mut corners = Vec::new();
        for z in [0.0, h] {
            for [x, y] in [[0.0, 0.0], [l, 0.0], [l, w], [0.0, w]] {
                corners.push(self.point(&[x, y, z]));
            }
        }
        let sides: [[usize; 4]; 6] =
            [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
        let faces = sides.map(|side| {
            let ring = self.add(&format!("IFCPOLYLOOP(({}))", side.map(|i| corners[i].clone()).join(",")));
            let bound = self.add(&format!("IFCFACEOUTERBOUND({ring},.T.)"));
            self.add(&format!("IFCFACE(({bound}))"))
        });
        let shell = self.add(&format!("IFCCLOSEDSHELL(({}))", faces.join(",")));
        self.add(&format!("IFCFACETEDBREP({shell})"))
    }

    /// A regular polygon around `(x, y)`, extruded upwards from height `z`.
    fn opening_solid(&mut self, [x, y]: [f64; 2], z: f64, depth: f64) -> String {
        let mut ring: Vec<String> = (0..CORNERS)
            .map(|i| {
                let angle = TAU * i as f64 / CORNERS as f64;
                self.point(&[x + RADIUS * angle.cos(), y + RADIUS * angle.sin()])
            })
            .collect();
        ring.push(ring[0].clone());
        let outline = self.add(&format!("IFCPOLYLINE(({}))", ring.join(",")));
        let profile = self.add(&format!("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,{outline})"));
        let frame = self.frame(z);
        let up = self.add("IFCDIRECTION((0.,0.,1.))");
        self.add(&format!("IFCEXTRUDEDAREASOLID({profile},{frame},{up},{depth:.9})"))
    }
}

/// A slab with one row of openings: every other one goes through, the rest
/// reach from the top to half the thickness. Returns the file and the slab's id.
fn slab_with_a_row_of_openings(size: [f64; 3]) -> (String, u32) {
    let mut lines = Lines::default();
    let metre = lines.add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)");
    let units = lines.add(&format!("IFCUNITASSIGNMENT(({metre}))"));
    let world = lines.frame(0.0);
    let context = lines.add(&format!("IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,{world},$)"));
    let project = lines.add(&format!("IFCPROJECT('{:022}',$,'synthetic',$,$,$,$,({context}),{units})", 1));
    let place = lines.add(&format!("IFCLOCALPLACEMENT($,{world})"));
    // A B-rep host, so the 2D route for extruded hosts does not take the slab.
    let brep = lines.faceted_box(size);
    let shape = lines.body(&context, "Brep", &brep);
    let slab = lines.add(&format!("IFCSLAB('{:022}',$,'slab',$,$,{place},{shape},$,.FLOOR.)", 2));
    for i in 0..OPENINGS {
        let centre = [MARGIN + RADIUS + i as f64 * PITCH, MARGIN + RADIUS];
        let (z, depth) = if i % 2 == 0 {
            (-0.05, THICKNESS + 0.1)
        } else {
            (THICKNESS / 2.0, THICKNESS / 2.0 + 0.05)
        };
        let solid = lines.opening_solid(centre, z, depth);
        let shape = lines.body(&context, "SweptSolid", &solid);
        let opening = lines.add(&format!(
            "IFCOPENINGELEMENT('{:022}',$,'opening',$,$,{place},{shape},$,.OPENING.)",
            100 + i
        ));
        lines.add(&format!("IFCRELVOIDSELEMENT('{:022}',$,$,$,{slab},{opening})", 1000 + i));
    }
    let building = lines.add(&format!("IFCBUILDING('{:022}',$,'b',$,$,$,$,$,.ELEMENT.,$,$,$)", 3));
    lines.add(&format!("IFCRELAGGREGATES('{:022}',$,$,$,{project},({building}))", 4));
    lines.add(&format!("IFCRELCONTAINEDINSPATIALSTRUCTURE('{:022}',$,$,$,({slab}),{building})", 5));
    let id = slab[1..].parse().expect("an entity number");
    (step_file("IFC4", &lines.0), id)
}

/// Directed edges without their opposite, vertices matched at 10 um.
fn unpaired_edges(mesh: &MeshData) -> i32 {
    let key = |i: u32| {
        let b = i as usize * 3;
        [0, 1, 2].map(|k| (f64::from(mesh.positions[b + k]) / 1.0e-5).round() as i64)
    };
    let mut edges: HashMap<([i64; 3], [i64; 3]), i32> = HashMap::new();
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(key);
        for (x, y) in [(a, b), (b, c), (c, a)] {
            *edges.entry((x.min(y), x.max(y))).or_insert(0) += if x < y { 1 } else { -1 };
        }
    }
    edges.values().map(|n| n.abs()).sum()
}

#[test]
fn issue_14136_a_slab_with_openings_side_by_side_is_closed() {
    let across = 2.0 * (MARGIN + RADIUS);
    let size = [across + (OPENINGS - 1) as f64 * PITCH, across, THICKNESS];
    let (content, slab) = slab_with_a_row_of_openings(size);
    let result = process_geometry(content.as_bytes());

    let meshes: Vec<&MeshData> = result.meshes.iter().filter(|m| m.express_id == slab).collect();
    assert_eq!(meshes.len(), 1, "the slab is one mesh");
    assert_eq!(unpaired_edges(meshes[0]), 0, "the slab is closed");

    // No two openings touch: half of them remove the full depth, half of them half of it.
    let outline = 0.5 * CORNERS as f64 * RADIUS * RADIUS * (TAU / CORNERS as f64).sin();
    let removed = outline * THICKNESS * 0.75 * OPENINGS as f64;
    let expected = size.iter().product::<f64>() - removed;
    let actual = signed_volume(&meshes[0].positions, &meshes[0].indices).abs();
    // One opening too shallow or too deep would miss this by more than six times.
    assert!(
        (actual - expected).abs() < removed * 1.0e-3,
        "the slab has {actual:.6} m3 of concrete, expected {expected:.6}"
    );
    assert_eq!(result.stats.total_csg_failures, 0, "no opening cut fails");
}
