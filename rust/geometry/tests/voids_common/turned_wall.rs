// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A box wall turned in plan and placed away from the origin, cut by box
//! openings: the shape on which f32 storage moves authored faces apart.

use super::production::{build_void_index_like_production, fold_origin};
use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::step::step_file;

const WALL: u32 = 100;

/// `[x0, x1, y0, y1, z0, z1]` in the wall's own frame (mm): x along the run,
/// y through the thickness, z up.
pub type Box6 = [f64; 6];

pub struct TurnedWall {
    /// Direction of the run in plan.
    pub run: [f64; 2],
    /// Position of the wall's corner in plan (mm).
    pub at: [f64; 2],
    /// Length, thickness and height (mm).
    pub size: [f64; 3],
    pub openings: Vec<Box6>,
}

impl TurnedWall {
    /// Millimetre IFC4: one wall, one `IfcOpeningElement` per box, every solid
    /// extruded through the wall's thickness.
    fn ifc(&self) -> String {
        let ([dx, dy], [x, y], [l, t, h]) = (self.run, self.at, self.size);
        let mut lines = vec![
            "#1=IFCCARTESIANPOINT((0.,0.,0.));".to_string(),
            "#2=IFCDIRECTION((0.,0.,1.));".to_string(),
            "#3=IFCDIRECTION((1.,0.,0.));".to_string(),
            "#4=IFCDIRECTION((0.,-1.,0.));".to_string(),
            "#5=IFCAXIS2PLACEMENT3D(#1,#2,#3);".to_string(),
            "#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);".to_string(),
            "#7=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);".to_string(),
            "#8=IFCUNITASSIGNMENT((#7));".to_string(),
            "#9=IFCPROJECT('0000000000000000000009',$,'p',$,$,$,$,(#6),#8);".to_string(),
            format!("#10=IFCCARTESIANPOINT(({x:?},{y:?},0.));"),
            format!("#11=IFCDIRECTION(({dx:?},{dy:?},0.));"),
            "#12=IFCAXIS2PLACEMENT3D(#10,#2,#11);".to_string(),
            "#13=IFCLOCALPLACEMENT($,#12);".to_string(),
        ];
        let mut element = |id: u32, class: &str, placement: &str, [x0, x1, y0, y1, z0, z1]: Box6| {
            let (cx, cz, w, h, depth) = ((x0 + x1) / 2.0, (z0 + z1) / 2.0, x1 - x0, z1 - z0, y1 - y0);
            let [p, a, r, o, f, s, b, d] = [1, 2, 3, 4, 5, 6, 7, 8].map(|k| id + k);
            lines.extend([
                format!("#{p}=IFCCARTESIANPOINT(({cx:?},{cz:?}));"),
                format!("#{a}=IFCAXIS2PLACEMENT2D(#{p},$);"),
                format!("#{r}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#{a},{w:?},{h:?});"),
                format!("#{o}=IFCCARTESIANPOINT((0.,{y1:?},0.));"),
                format!("#{f}=IFCAXIS2PLACEMENT3D(#{o},#4,#3);"),
                format!("#{s}=IFCEXTRUDEDAREASOLID(#{r},#{f},#2,{depth:?});"),
                format!("#{b}=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#{s}));"),
                format!("#{d}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{b}));"),
                format!("#{id}={class}('{id:022}',$,'e',$,$,{placement},#{d},$,$);"),
            ]);
            if id != WALL {
                let (place, void) = (id + 9, id + 10);
                lines.push(format!("#{place}=IFCLOCALPLACEMENT(#13,#5);"));
                lines.push(format!("#{void}=IFCRELVOIDSELEMENT('{void:022}',$,$,$,#{WALL},#{id});"));
            }
        };
        element(WALL, "IFCWALL", "#13", [0.0, l, 0.0, t, 0.0, h]);
        for (i, &opening) in self.openings.iter().enumerate() {
            let id = WALL + 20 * (i as u32 + 1);
            element(id, "IFCOPENINGELEMENT", &format!("#{}", id + 9), opening);
        }
        step_file("IFC4", &lines)
    }

    /// The wall as production cuts it, in world coordinates (m).
    pub fn cut(&self, local_frame: bool) -> Mesh {
        let mut mesh = self.cut_as_stored(local_frame);
        fold_origin(&mut mesh);
        mesh
    }

    /// The wall as production stores it (m): with `local_frame` relative to its
    /// own origin, as in the browser.
    pub fn cut_as_stored(&self, local_frame: bool) -> Mesh {
        self.cut_with_router(&GeometryRouter::with_scale_and_local_frame(0.001, local_frame))
    }

    /// Keep the caller's router so tests can inspect the host cut diagnostics.
    pub fn cut_with_router(&self, router: &GeometryRouter) -> Mesh {
        let content = self.ifc();
        let voids = build_void_index_like_production(&content);
        assert_eq!(voids.get(&WALL).map(Vec::len), Some(self.openings.len()));
        let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
        let wall = decoder.decode_by_id(WALL).expect("decode the wall");
        router
            .process_element_with_voids(&wall, &mut decoder, &voids)
            .expect("cut the wall")
    }

    /// The authored volume (m³), for openings that do not overlap.
    pub fn volume(&self) -> f64 {
        let removed: f64 = self
            .openings
            .iter()
            .map(|o| (0..3).map(|k| o[2 * k + 1].min(self.size[k]) - o[2 * k].max(0.0)).map(|d| d.max(0.0)).product::<f64>())
            .sum();
        (self.size.iter().product::<f64>() - removed) / 1.0e9
    }

    /// How often a ray through the thickness at `x` along the run and height
    /// `z` (mm) meets `mesh`: twice for a wall, never for an opening.
    #[allow(dead_code)]
    pub fn hits(&self, mesh: &Mesh, x: f64, z: f64) -> usize {
        let ([dx, dy], [ax, ay]) = (self.run, self.at);
        let seen = |i: u32| {
            let p = [0, 1, 2].map(|k| (f64::from(mesh.positions[i as usize * 3 + k]) + mesh.origin[k]) * 1.0e3);
            ((p[0] - ax) * dx + (p[1] - ay) * dy - x, p[2] - z)
        };
        let left = |a: (f64, f64), b: (f64, f64)| a.0 * b.1 - a.1 * b.0 > 0.0;
        mesh.indices
            .chunks_exact(3)
            .filter(|t| {
                let [a, b, c] = [t[0], t[1], t[2]].map(seen);
                left(a, b) == left(b, c) && left(b, c) == left(c, a)
            })
            .count()
    }

    /// Assert the cut is closed and has the authored volume to within 0.05%,
    /// in both storage frames.
    pub fn assert_cut_as_authored(&self) {
        use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};
        for local_frame in [true, false] {
            let mesh = self.cut(local_frame);
            let open = open_edges(&mesh.positions, &mesh.indices, Key::Grid(1.0e-3));
            assert_eq!(open, 0, "local frame {local_frame}: the cut is torn");
            let (volume, authored) = (signed_volume(&mesh.positions, &mesh.indices), self.volume());
            assert!(
                (volume / authored - 1.0).abs() < 5.0e-4,
                "local frame {local_frame}: {volume:.4} m3, authored {authored:.4} m3"
            );
        }
    }
}
