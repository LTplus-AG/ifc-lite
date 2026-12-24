//! Temporary: open edges after each stage of the nine #14933 cuts. Needs --features csg_capture.
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::csg_capture::{drain, set_enabled, CapturedCsgJob};
use ifc_lite_geometry::kernel::{arrangement, budget, mesh_bridge};
use ifc_lite_geometry::{ClippingProcessor, GeometryRouter, Mesh};
use std::collections::HashMap;

const HEAD: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t','2026-12-24T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6i',$,'P',$,$,$,$,(#2),#3);\n#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n#3=IFCUNITASSIGNMENT((#6));\n#4=IFCCARTESIANPOINT((0.,0.,0.));\n#5=IFCAXIS2PLACEMENT3D(#4,$,$);\n#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#7=IFCDIRECTION((0.,0.,1.));\n#10=IFCWALL('1Twin14149MissWall01',$,'W',$,$,#11,#12,$,$);\n#11=IFCLOCALPLACEMENT($,#5);\n#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n";
fn file(kind: &str, body: &str) -> String {
    format!("{HEAD}#13=IFCSHAPEREPRESENTATION(#2,'Body','{kind}',(#30));\n{body}ENDSEC;\nEND-ISO-10303-21;\n")
}
fn boxs(id: u32, c: [f64; 3], s: [f64; 3]) -> String {
    format!("#{a}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{:?},{:?});\n#{b}=IFCCARTESIANPOINT(({:?},{:?},{:?}));\n#{d}=IFCAXIS2PLACEMENT3D(#{b},$,$);\n#{id}=IFCEXTRUDEDAREASOLID(#{a},#{d},#7,{:?});\n",
        s[0], s[1], c[0], c[1], c[2], s[2], a = id + 1, b = id + 2, d = id + 3)
}
fn quarter(id: u32, r: f64, n: usize, nurbs: bool, z: f64, h: f64) -> String {
    let mut s = String::new();
    let mut pts = vec![[0.0, 0.0]];
    for i in 0..=n {
        let t = i as f64 / n as f64;
        pts.push(if nurbs {
            let w = 0.707106781186548;
            let (a, b, c) = ((1. - t) * (1. - t), 2. * t * (1. - t) * w, t * t);
            [r * (a + b) / (a + b + c), r * (b + c) / (a + b + c)]
        } else { let q = std::f64::consts::FRAC_PI_2 * t; [r * q.cos(), r * q.sin()] });
    }
    pts[1] = [r, 0.]; let l = pts.len() - 1; pts[l] = [0., r];
    let list: Vec<String> = pts.iter().enumerate().map(|(i, p)| { s += &format!("#{}=IFCCARTESIANPOINT(({:?},{:?}));\n", 1000 + i, p[0], p[1]); format!("#{}", 1000 + i) }).collect();
    s + &format!("#{a}=IFCPOLYLINE(({},#1000));\n#{b}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{a});\n#{c}=IFCCARTESIANPOINT((0.,0.,{z:?}));\n#{d}=IFCAXIS2PLACEMENT3D(#{c},$,$);\n#{id}=IFCEXTRUDEDAREASOLID(#{b},#{d},#7,{h:?});\n", list.join(","), a = id + 1, b = id + 2, c = id + 3, d = id + 4)
}

/// Triangles, open edges (bit exact / 0.1 mm grid) and triangles under the 1/65536 cleanup height.
fn stat(m: &Mesh) -> String {
    let p = |i: u32| { let i = i as usize * 3; [m.positions[i] as f64, m.positions[i + 1] as f64, m.positions[i + 2] as f64] };
    let open = |g: Option<f64>| {
        let mut e: HashMap<([i64; 3], [i64; 3]), i32> = HashMap::new();
        let k = |i: u32| p(i).map(|v| match g { Some(g) => (v / g).round() as i64, None => (v + 0.0).to_bits() as i64 });
        for t in m.indices.chunks_exact(3) { for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let (a, b) = (k(a), k(b));
            if a < b { *e.entry((a, b)).or_default() += 1 } else if b < a { *e.entry((b, a)).or_default() -= 1 }
        } }
        e.values().map(|v| v.abs()).sum::<i32>()
    };
    let mut clean = m.clone();
    clean.clean_degenerate();
    format!("{}/{}/{}/{}", m.indices.len() / 3, open(None), open(Some(1e-4)), m.indices.len() / 3 - clean.indices.len() / 3)
}
fn millimetres(src: &str, r: f64, n: usize, nu: bool, z: f64) -> String {
    let _ = src;
    let c = r / 2f64.sqrt();
    let k = 1000.;
    file("CSG", &(String::from("#30=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#60);\n") + &boxs(40, [c * k, c * k, 0.], [10. * k, 3. * k, 0.3 * k]) + &quarter(60, r * k, n, nu, z * k, k))).replace("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)", "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)")
}
#[test]
fn units() {
    println!("ZM millimetre files, final: tris/open exact/open 0.1mm/slivers");
    for (r, n, nu, z) in [(3., 768, false, 0.), (3., 192, true, -0.25), (3., 384, true, -0.25), (3., 768, false, -0.25), (3., 768, true, -0.25), (10., 384, false, -0.25), (10., 768, false, -0.25), (3., 96, true, -0.25), (10., 192, false, -0.25)] {
        let src = millimetres("", r, n, nu, z);
        let index = ifc_lite_core::build_entity_index(src.as_bytes());
        let mut dec = EntityDecoder::with_index(src.as_bytes(), index);
        let router = GeometryRouter::with_units(src.as_bytes(), &mut dec);
        let e = dec.decode_by_id(10).unwrap();
        let _s = budget::enter_element();
        let last = router.process_element(&e, &mut dec).unwrap();
        println!("ZM r{r} n{n} {} z{z} final {} rec {}", if nu { "nurbs" } else { "equal" }, stat(&last), router.take_csg_failures().values().flatten().count());
    }
}
#[test]
fn stages() {
    println!("ZZ each: tris/open exact/open 0.1mm/slivers");
    for (r, n, nu, z) in [(3., 768, false, 0.), (3., 192, true, -0.25), (3., 384, true, -0.25), (3., 768, false, -0.25), (3., 768, true, -0.25), (10., 384, false, -0.25), (10., 768, false, -0.25), (3., 96, true, -0.25), (10., 192, false, -0.25)] {
        let c = r / 2f64.sqrt();
        let src = file("CSG", &(String::from("#30=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#60);\n") + &boxs(40, [c, c, 0.], [10., 3., 0.3]) + &quarter(60, r, n, nu, z, 1.)));
        let index = ifc_lite_core::build_entity_index(src.as_bytes());
        let mut dec = EntityDecoder::with_index(src.as_bytes(), index);
        let router = GeometryRouter::with_units(src.as_bytes(), &mut dec);
        let e = dec.decode_by_id(10).unwrap();
        set_enabled(true);
        let last = { let _s = budget::enter_element(); router.process_element(&e, &mut dec).unwrap() };
        set_enabled(false);
        let records = router.take_csg_failures().values().flatten().count();
        let mut line = format!("ZZ r{r} n{n} {} z{z}", if nu { "nurbs" } else { "equal" });
        for job in drain() {
            let CapturedCsgJob::Single { host, cutter, .. } = &job else { line += " BATCH"; continue };
            let raw = { let _s = budget::enter_element(); mesh_bridge::subtract(host, cutter) };
            let _s = budget::enter_element();
            // Without the plane weld, which is private.
            budget::begin();
            let (_, _, conforming) = arrangement::difference_all_lenient_with_conformity(&mesh_bridge::mesh_to_tris(host), &[&mesh_bridge::mesh_to_tris(cutter)]);
            drop(_s);
            let _s = budget::enter_element();
            let merged = job.replay(&ClippingProcessor::new()).into_mesh().unwrap_or_default();
            line += &format!(" cutter {} raw {} conf {conforming} merged {}", stat(cutter), stat(&raw), stat(&merged));
        }
        println!("{line} final {} rec {records}", stat(&last));
    }
}
