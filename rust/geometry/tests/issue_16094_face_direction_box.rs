// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16094: which side of a part of an `IfcAdvancedBrep` is outward. Turned faces make the
//! inside of a recess a body as good as any, so a part has to reach a side of the box round
//! the whole solid and look out of it, and its flat faces have to agree with their loops.
//! Every plate here is right where it is measured and its recess is cut. Nothing may be turned.

#[path = "fixtures/advanced_solid.rs"]
#[allow(dead_code)] // Several test files share it, and none uses all of it.
mod solid;
#[path = "fixtures/advanced_plate.rs"]
#[allow(dead_code)]
mod plate;
use ifc_lite_geometry::{Mesh, TessellationQuality};
use plate::{back, parts, rect, up_in, Corners, Place, Plate, DEEP, LEVELS, LID, PLATE};
use solid::{reversed, Bound, Loop, Ring, Round, Senses, Solid};

/// The solid as it is drawn and as the viewer gets it.
fn stages(solid: &Solid) -> [(&'static str, Mesh); 2] {
    [("drawn", solid.clone().drawn()), ("meshed", solid.clone().mesh())]
}

/// The area of a flat face as it is drawn, less than zero from behind. `corners` run round it
/// as seen from the side it has to look to.
fn area_along(mesh: &Mesh, corners: &Corners) -> f64 {
    let normal = |p: &[[f64; 3]]| {
        let sides = p.windows(2).map(|w| [0, 1].map(|k| [0, 1, 2].map(|axis| w[k][axis] - p[0][axis])));
        sides.fold([0.; 3], |n, [u, v]| [n[0] + u[1] * v[2] - u[2] * v[1], n[1] + u[2] * v[0] - u[0] * v[2], n[2] + u[0] * v[1] - u[1] * v[0]])
    };
    let within = |p: &[f64; 3]| (0..3).all(|axis| {
        let along = corners.iter().map(|corner| corner[axis]);
        // What `f32` rounds off at 512 m is less.
        p[axis] > along.clone().fold(f64::INFINITY, f64::min) - 1e-4 && p[axis] < along.fold(f64::NEG_INFINITY, f64::max) + 1e-4
    });
    let way = normal(corners);
    let length = way.iter().map(|c| c * c).sum::<f64>().sqrt();
    let seen = |t: [[f64; 3]; 3]| normal(&t).iter().zip(way).map(|(a, b)| 0.5 * a * b / length).sum::<f64>();
    parts(mesh).filter(|t| t.iter().all(within)).map(seen).sum()
}

fn moved(corners: Corners, far: f64) -> Corners {
    corners.into_iter().map(|p| p.map(|c| c + far)).collect()
}

/// A level this far over the underside is not in one plane with it. At 512 m the two have the
/// same number as `f32`.
const THIN: f64 = 0.00002;

/// The walls of a recess are drawn from behind and its floor is right. A block of the size of
/// its mouth stands over it, so four triangles use each edge there, and in the mesh the recess
/// hangs together with nothing else. Turned, its floor would make a block of the air in it.
#[test]
fn issue_16094_the_floor_of_a_recess_under_a_block_stays() {
    for (far, deep) in [(0., DEEP), (0., THIN), (512., THIN)] {
        let mut plate = Plate::at(far, &rect(PLATE, 1.), &[]).bare();
        plate.face(plate.top, &rect(PLATE, 1.));
        plate.solid.senses = Senses::Behind;
        plate.walls(&back(rect(LID, 1.)), deep, 1., &[]);
        plate.solid.senses = Senses::Forward;
        let floor = plate.solid.level(deep, true);
        plate.face(floor, &rect(LID, deep));
        plate.face(plate.top, &back(rect(LID, 1.)));
        plate.solid.group += 1;
        plate.walls(&rect(LID, 1.5), 1., 1.5, &[]);
        let (lower, upper) = (plate.solid.level(1., false), plate.solid.level(1.5, true));
        plate.face(lower, &back(rect(LID, 1.)));
        plate.face(upper, &rect(LID, 1.5));
        for quality in LEVELS {
            plate.solid.quality = quality;
            for (stage, mesh) in stages(&plate.solid) {
                let what = format!("a floor at {deep}, {far} m away, {quality:?}, {stage}");
                let [floor, top] = [(LID, deep), (PLATE, 1.)].map(|(place, z)| area_along(&mesh, &moved(rect(place, z), far)));
                assert!((floor - 2.).abs() < 1e-5, "{what}: {floor} m2 up in the floor");
                // The underside of the block takes its 2 square metres from the 10 of the top.
                assert!((top - 8.).abs() < 1e-5, "{what}: {top} m2 up at the top");
            }
        }
    }
}

/// The faces of a closed void with their planes, each seen from within it.
fn void(solid: &mut Solid, place: Place, [low, high]: [f64; 2]) -> Vec<(usize, Corners)> {
    let corners = back(rect(place, 0.));
    let mut faces = Vec::new();
    for (i, &[x0, y0, _]) in corners.iter().enumerate() {
        let [x1, y1, _] = corners[(i + 1) % 4];
        let plane = solid.plane([x0, y0, 0.], [y1 - y0, x0 - x1, 0.]);
        faces.push((plane, vec![[x0, y0, low], [x1, y1, low], [x1, y1, high], [x0, y0, high]]));
    }
    faces.push((solid.level(low, true), rect(place, low)));
    faces.push((solid.level(high, false), back(rect(place, high))));
    faces
}

/// A closed void in a plate that also has a recess. All its faces but one are drawn from
/// behind, and that one is right. The void shares no edge with the rest, so its loops can also
/// run the wrong way all together. It lies apart, or meets the recess in one corner, or its
/// floor is hardly above the underside of the plate.
#[test]
fn issue_16094_a_right_face_of_a_void_stays() {
    const APART: Place = [0.25, 0.25, 0.75, 0.75];
    const AT_A_CORNER: Place = [LID[2], LID[3], 3.5, 2.5];
    for (far, place, heights) in [(0., APART, [0.25, 0.75]), (0., AT_A_CORNER, [0.25, DEEP]), (0., APART, [THIN, 0.75]), (512., APART, [THIN, 0.75])] {
        for case in 0..12 {
            let (right, backward) = (case / 2, case % 2 == 1);
            let mut plate = Plate::at(far, &rect(PLATE, 1.), &[]).bare();
            plate.face(plate.top, &rect(PLATE, 1.));
            plate.recess(LID, &[]);
            let faces = void(&mut plate.solid, place, heights);
            for (k, (plane, corners)) in faces.iter().enumerate() {
                let edges = plate.solid.polygon(corners);
                let edges = if backward { reversed(&edges) } else { edges };
                plate.solid.marked(*plane, &[(edges, Bound::Outline, (k == right) != backward)]);
            }
            // `mesh` may turn a closed body as a whole, which is not what is tested here.
            let mesh = plate.solid.drawn();
            let what = format!("{place:?} from {heights:?}, {far} m away, face {right} is right, the loops run backward: {backward}");
            for (k, (_, corners)) in faces.into_iter().enumerate() {
                let got = area_along(&mesh, &moved(corners, far));
                assert!(if k == right { got > 0.1 } else { got < -0.1 }, "{what}: {got} m2 of face {k}");
            }
            let top = area_along(&mesh, &moved(rect(PLATE, 1.), far));
            assert!((top - 10.).abs() < 1e-5, "{what}: {top} m2 up at the top");
        }
    }
}

/// A long narrow floor lies hardly over an underside that slopes. At 512 m its level has the
/// lowest number that there is as `f32`, and the slope reaches as low only at its foot. It is the
/// floor of a closed void in a plate, or of a recess in a body whose outer faces all slope, so
/// that there is but one part. It is right, and all faces beside it are drawn from behind.
#[test]
fn issue_16094_a_floor_just_over_a_sloping_underside_stays() {
    const FLOOR: Place = [1., 1. / 4096., 129., 3. / 4096.];
    const OUTER: Place = [0., 0., 130., 3.];
    const OVER: f64 = 0.000028;
    let slope = |place: Place, z: f64| -> Corners { rect(place, z).into_iter().map(|[x, y, z]| [x, y, z + 0.02 * y]).collect() };
    for (far, single) in [(0., false), (512., false), (0., true), (512., true)] {
        let mut plate = Plate::at(far, &rect(PLATE, 1.), &[]).bare();
        plate.solid.faces.clear();
        let under = plate.solid.plane([0.; 3], [0., 0.02, -1.]);
        if single {
            plate.solid.senses = Senses::Behind;
            plate.top = plate.solid.plane([0., 0., 1.], [0., -0.02, 1.]);
            let (top, mouth) = (slope([-1., -1., 131., 4.], 1.), slope([1., -0.25, 129., 0.25], 1.));
            plate.between(&slope(OUTER, 0.), &top);
            plate.between(&back(rect(FLOOR, OVER)), &back(mouth.clone()));
            plate.face(plate.top, &top);
            plate.face(plate.top, &back(mouth));
            plate.face(under, &back(slope(OUTER, 0.)));
            plate.solid.senses = Senses::Forward;
            let floor = plate.solid.level(OVER, true);
            plate.face(floor, &rect(FLOOR, OVER));
        } else {
            plate.between(&slope(OUTER, 0.), &rect(OUTER, 1.));
            plate.face(under, &back(slope(OUTER, 0.)));
            plate.face(plate.top, &rect(OUTER, 1.));
            plate.recess(LID, &[]);
            for (k, (plane, corners)) in void(&mut plate.solid, FLOOR, [OVER, 0.25]).into_iter().enumerate() {
                let edges = plate.solid.polygon(&corners);
                plate.solid.marked(plane, &[(edges, Bound::Outline, k == 4)]);
            }
        }
        let floor = area_along(&plate.solid.drawn(), &moved(rect(FLOOR, OVER), far));
        assert!((floor - 0.0625).abs() < 1e-5, "{far} m away, one part: {single}: {floor} m2 up in the floor");
    }
}

/// The same with one part, wider and far to the east. The levels in the file are told apart by
/// their height alone, however large the other numbers are.
#[test]
fn issue_16094_a_floor_over_a_sloping_underside_far_to_the_east_stays() {
    const OVER: f64 = 0.000028;
    for east in [0., 17_179_869_184.] {
        let ring = |[x0, y0, x1, y1]: Place, z: f64, slope: f64| -> Corners {
            rect([east + x0, y0, east + x1, y1], z).into_iter().map(|[x, y, z]| [x, y + 512., z + slope * y + 512.]).collect()
        };
        let (bottom, top) = (ring([0., 0., 8192., 3.], 0., 0.02), ring([-2048., -1., 10240., 4.], 1., 0.02));
        let (mouth, floor) = (ring([2048., -0.25, 6144., 0.25], 1., 0.02), ring([2048., 1. / 4096., 6144., 3. / 4096.], OVER, 0.));
        let mut plate = Plate::new(&rect(PLATE, 1.), &[]).bare();
        plate.solid.faces.clear();
        plate.solid.senses = Senses::Behind;
        plate.between(&bottom, &top);
        plate.between(&back(floor.clone()), &back(mouth.clone()));
        plate.top = plate.solid.plane(top[0], [0., -0.02, 1.]);
        plate.face(plate.top, &top);
        plate.face(plate.top, &back(mouth));
        let under = plate.solid.plane(bottom[0], [0., 0.02, -1.]);
        plate.face(under, &back(bottom));
        plate.solid.senses = Senses::Forward;
        let level = plate.solid.plane(floor[0], [0., 0., 1.]);
        plate.face(level, &floor);
        let up = area_along(&plate.solid.drawn(), &floor);
        assert!((up - 2.).abs() < 1e-5, "{east} m to the east: {up} m2 up in the floor");
    }
}

/// A tetrahedron touches the top edge of a plate. Two edges of the file lie there, and each
/// has a face of the plate and one of the tetrahedron, so that the two bodies are one part.
/// One face of the tetrahedron looks out and is right. The others look in.
#[test]
fn issue_16094_a_right_face_of_a_body_that_touches_another_stays() {
    let [p, q, r, s] = [[4., 0., 1.], [4., 3., 1.], [5., 1., 2.], [5., 2., 1.5]];
    let mut plate = Plate::new(&rect(PLATE, 1.), &[]).bare();
    for (k, corners) in [[p, q, r], [q, p, s], [r, q, s], [p, r, s]].into_iter().enumerate() {
        let [u, v] = [corners[1], corners[2]].map(|c| [0, 1, 2].map(|axis| c[axis] - corners[0][axis]));
        let plane = plate.solid.plane(corners[0], [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
        let edges = plate.solid.polygon(&corners);
        plate.solid.marked(plane, &[(edges, Bound::Outline, k != 3)]);
        if k == 0 {
            plate.solid.another_edge([p, q], false);
            plate.face(plate.top, &rect(PLATE, 1.));
        }
    }
    plate.recess(LID, &[]);
    let inward = area_along(&plate.solid.drawn(), &vec![p, r, s]);
    assert!((inward + 0.875_f64.sqrt()).abs() < 1e-5, "{inward} m2 look into the tetrahedron");
}

/// No corner of the circle lies near an axis, where what is rounded off would part rims that
/// are the same.
const CENTRE: (f64, f64) = (2.5, 0.7);
const WIDE: Place = [-1., -3., 6., 4.];

fn circle(solid: &mut Solid, z: f64, r: f64) -> Ring {
    let (x, y) = CENTRE;
    solid.ring(z, &[(x + r, y), (x, y + r), (x - r, y), (x, y - r)], vec![Some((x, y, r)); 4])
}

/// A wide plate with a round recess: its mouth, and a floor with the radius of its wall. The
/// lid over the mouth is on the plane of the top. Within the mouth the top can have an
/// `island`, a loop that is called a hole and runs like the outline.
fn round_recess(mouth: f64, wall: f64, right_wall: bool, island: Option<&Corners>, quality: TessellationQuality) -> Solid {
    let mut plate = Plate::new(&rect(WIDE, 1.), &[]).bare();
    plate.solid.quality = quality;
    let mut loops = vec![(plate.solid.polygon(&rect(WIDE, 1.)), Bound::Outline, true)];
    loops.extend(island.map(|corners| (plate.solid.polygon(corners), Bound::Hole, true)));
    plate.solid.marked(plate.top, &loops);
    let (low, high) = (circle(&mut plate.solid, DEEP, wall), circle(&mut plate.solid, 1., mouth));
    plate.solid.same_sense = right_wall;
    plate.solid.walls(&low, &high, true, Round::Cylinder);
    plate.solid.same_sense = true;
    let floor = plate.solid.level(DEEP, true);
    plate.solid.filled(floor, &low.edges, true);
    plate.solid.filled(plate.top, &reversed(&high.edges), true);
    plate.solid
}

/// The round wall is drawn from behind and ends a little beside the rim of the mouth, so the
/// wall and the floor hang together with nothing else. The floor is right.
#[test]
fn issue_16094_the_floor_of_a_round_recess_with_a_gap_stays() {
    for quality in LEVELS {
        let solid = round_recess(2.001, 2., false, None, quality);
        for (stage, mesh) in stages(&solid) {
            let [floor, top] = [DEEP, 1.].map(|z| up_in(&mesh, WIDE, z));
            // The top has 49 square metres less the mouth.
            assert!(floor > 11. && floor < 12.6 && top > 36. && top < 38., "{quality:?}, {stage}: {floor} m2 up in the floor and {top} in the top");
        }
    }
}

/// A round body stands over the round mouth of a recess. Its underside has the same rim, bit
/// for bit, and the walls of both end beside it. So two triangles use each edge there, of two
/// faces that do not touch in the file. With a square island in the mouth they do, along its
/// edges, and their round rims are still two. The underside is right.
#[test]
fn issue_16094_the_underside_of_a_round_body_over_a_mouth_stays() {
    let square = rect([2., 0.25, 3., 1.25], 1.);
    for (island, quality) in [false, true].into_iter().flat_map(|island| LEVELS.map(|quality| (island, quality))) {
        let mut solid = round_recess(2., 2.001, true, island.then_some(&square), quality);
        // The wall gets its radius from the ring that comes first, here the upper one.
        let (high, low) = (circle(&mut solid, 2., 2.001), circle(&mut solid, 1., 2.));
        solid.same_sense = false;
        solid.walls(&high, &low, true, Round::Cylinder);
        solid.same_sense = true;
        let (under, over) = (solid.level(1., false), solid.level(2., true));
        let mut loops: Vec<(Loop, Bound, bool)> = vec![(reversed(&low.edges), Bound::Outline, true)];
        if island {
            loops.push((reversed(&solid.polygon(&square)), Bound::Hole, false));
        }
        solid.marked(under, &loops);
        solid.filled(over, &high.edges, true);
        // The top looks up round the mouth, and the underside down over it. Both up would be 49.
        // The island looks up, and the underside leaves it out.
        // `mesh` joins the two bodies at the rim, with or without this pass.
        let up = up_in(&solid.drawn(), WIDE, 1.) - if island { 2. } else { 0. };
        assert!(up > 23.8 && up < 27., "an island: {island}, {quality:?}: {up} m2 up in the top and the underside");
    }
}
