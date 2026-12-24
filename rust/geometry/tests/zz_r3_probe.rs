//! scratch probe
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::budget;
use ifc_lite_geometry::GeometryRouter;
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
fn run(name: &str, src: &str) {
    let index = ifc_lite_core::build_entity_index(src.as_bytes());
    let mut dec = EntityDecoder::with_index(src.as_bytes(), index);
    let mut router = GeometryRouter::with_units(src.as_bytes(), &mut dec);
    let e = dec.decode_by_id(10).unwrap();
    let _s = budget::enter_element();
    let t0 = std::time::Instant::now();
    let m = router.process_element(&e, &mut dec).unwrap();
    let dt = t0.elapsed();
    let p = |i: u32| { let i = i as usize * 3; [m.positions[i] as f64, m.positions[i + 1] as f64, m.positions[i + 2] as f64] };
    let mut vol = 0.0;
    for t in m.indices.chunks_exact(3) {
        let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
        vol += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    let open = |q: Option<f64>| {
        let mut e: HashMap<_, i32> = HashMap::new();
        let k = |i: u32| p(i).map(|v| match q { Some(g) => (v / g).round() as i64, None => (v as f32 + 0.0).to_bits() as i64 });
        for t in m.indices.chunks_exact(3) { for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let (a, b) = (k(a), k(b)); if a == b { continue; }
            if a < b { *e.entry((a, b)).or_default() += 1 } else { *e.entry((b, a)).or_default() -= 1 } } }
        e.values().map(|v| v.abs()).sum::<i32>()
    };
    let f: Vec<String> = router.take_csg_failures().values().flatten().map(|f| format!("{:?}", f.reason)).collect();
    budget::zz_fold(); ifc_lite_geometry::kernel::zz::report(name);
    println!("{name}: {:?} tris {} vol {:.6} open exact {} 0.1mm {} esc {} fails {:?}", dt, m.indices.len() / 3, vol / 6., open(None), open(Some(1e-4)), budget::element_count(), f);
}
#[test]
fn probe() {
    let which = std::env::var("R3").unwrap_or_default();
    let dir = std::env::temp_dir().join("r3-perf"); let _ = std::fs::create_dir_all(&dir); let dir = dir.display().to_string();
    let perf = |tag: &str| std::process::Command::new("perf").args(["record", "-q", "-F", "199", "--call-graph", "dwarf,16384", "-o", &format!("{dir}/{tag}.data"), "-p", &std::process::id().to_string()]).spawn().ok();
    let stop = |c: Option<std::process::Child>| if let Some(mut c) = c { let _ = std::process::Command::new("kill").args(["-INT", &c.id().to_string()]).status(); let _ = c.wait(); };
    if which.contains("a") {
        for n in std::env::var("N").unwrap_or("1536,6144,24576,49152,98304".into()).split(',') { let n: usize = n.parse().unwrap(); let r = 1e7;
            let p = { let _ = &perf; None };
            run(&format!("14931 n={n}"), &file("CSG", &(String::from("#30=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#60);\n") + &boxs(40, [0., 0., 0.], [4. * r, 4. * r, 0.5]) + &quarter(60, r, n, false, 0., 1.)))); stop(p); }
    }
    if which.contains("b") {
        for (r, n, nu, z) in [(3., 768, false, 0.), (3., 192, true, -0.25), (3., 384, true, -0.25), (3., 768, false, -0.25), (3., 768, true, -0.25), (10., 384, false, -0.25), (10., 768, false, -0.25), (3., 96, true, -0.25), (10., 192, false, -0.25)] {
            let c = r / 2f64.sqrt();
            run(&format!("14933 r={r} n={n} nurbs={nu} z={z}"), &file("CSG", &(String::from("#30=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#60);\n") + &boxs(40, [c, c, 0.], [10., 3., 0.3]) + &quarter(60, r, n, nu, z, 1.)))); }
    }
    if which.contains("c") {
        let p = "#80=IFCCARTESIANPOINT((0.,0.,-1.002));\n#81=IFCAXIS2PLACEMENT3D(#80,$,$);\n#82=IFCPLANE(#81);\n#83=IFCCARTESIANPOINT((-3.,-3.));\n#84=IFCCARTESIANPOINT((3.,-3.));\n#85=IFCCARTESIANPOINT((3.,3.));\n#86=IFCCARTESIANPOINT((-3.,3.));\n#87=IFCPOLYLINE((#83,#84,#85,#86,#83));\n#88=IFCPOLYGONALBOUNDEDHALFSPACE(#82,.F.,#5,#87);\n";
        run("14808 cutter emptied (want 16)", &file("CSG", &format!("#30=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#31);\n#31=IFCBOOLEANRESULT(.DIFFERENCE.,#60,#88);\n{}{}{p}", boxs(40, [0.; 3], [4., 4., 1.]), boxs(60, [0., 0., -1.], [2., 2., 3.]))));
        run("14808 item itself (want 12 kept)", &file("CSG", &format!("#30=IFCBOOLEANRESULT(.DIFFERENCE.,#60,#88);\n{}{p}", boxs(60, [0., 0., -1.], [2., 2., 3.]))));
        let bc = format!("{}{}{}", boxs(40, [0.; 3], [4., 4., 1.]), boxs(50, [0.; 3], [1., 1., 1.]), boxs(60, [5., 0., 0.], [1., 1., 1.]));
        for op in ["DIFFERENCE", "UNION"] {
            run(&format!("14799 {op} (want 16, no record)"), &file("CSG", &format!("#30=IFCBOOLEANRESULT(.{op}.,#40,#31);\n#31=IFCBOOLEANRESULT(.INTERSECTION.,#50,#60);\n{bc}")));
        }
        run("14799 A-(B-big) (want 16, no record)", &file("CSG", &format!("#30=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#31);\n#31=IFCBOOLEANRESULT(.DIFFERENCE.,#50,#40);\n{bc}")));
    }
    if which == "abc" {
        let o = std::process::Command::new("cargo").args(["test", "-p", "ifc-lite-geometry", "--lib", "--", "boolean", "construction", "csg", "kernel::mesh_bridge"]).current_dir("../..").output().unwrap();
        println!("{}\n{}", String::from_utf8_lossy(&o.stderr).lines().filter(|l| !l.contains("Compiling")).collect::<Vec<_>>().join("\n"), String::from_utf8_lossy(&o.stdout).lines().filter(|l| !l.ends_with("ok")).collect::<Vec<_>>().join("\n"));
    }
}
