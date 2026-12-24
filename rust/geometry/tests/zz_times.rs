//! temporary measurement, not for merging
use ifc_lite_geometry::kernel::{budget, mesh_volume::mesh_volume};
use ifc_lite_geometry::{ClippingProcessor, GroupCut, Mesh, Point3, Vector3};
/// The prism over a closed counter-clockwise outline that every corner sees from the first one.
fn prism(outline: &[[f64; 2]], [low, high]: [f64; 2]) -> Mesh {
    let n = outline.len() as u32;
    let mut mesh = Mesh::new();
    for z in [low, high] {
        for p in outline {
            mesh.add_vertex(Point3::new(p[0], p[1], z), Vector3::zeros());
        }
    }
    for i in 1..n - 1 {
        mesh.indices.extend_from_slice(&[0, i + 1, i, n, n + i, n + i + 1]);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        mesh.indices.extend_from_slice(&[i, j, n + j, i, n + j, n + i]);
    }
    mesh
}

/// The issue's cut at any size: a quarter disc of radius 1e7 and height 1 in a flat box. Both
/// start at the same height, and the box is half as high.
fn quarter_disc_cut(segments: usize) -> (Mesh, Mesh) {
    let (r, h) = (1e7, 2e7);
    let mut outline = vec![[0.0, 0.0]];
    outline.extend((0..=segments).map(|i| {
        let angle = std::f64::consts::FRAC_PI_2 * i as f64 / segments as f64;
        [r * angle.cos(), r * angle.sin()]
    }));
    (prism(&[[-h, -h], [h, -h], [h, h], [-h, h]], [0.0, 0.5]), prism(&outline, [0.0, 1.0]))
}

#[test]
fn times() {
    for n in std::env::var("D").unwrap().split(' ') {
        let (host, cutter) = quarter_disc_cut(n.parse().unwrap());
        let _element = budget::enter_element();
        let t = std::time::Instant::now();
        let o = ClippingProcessor::new().subtract_operand(&host, &cutter);
        println!("ZT disc {n}: count {} {:?} {}", budget::count(), t.elapsed(), match o { GroupCut::Cut(m) => format!("cut volume {}", mesh_volume(&m)), GroupCut::Rejected(r) => format!("rejected {r:?}"), _ => "other".into() });
        ifc_lite_geometry::kernel::zz::report("disc");
    }
}
