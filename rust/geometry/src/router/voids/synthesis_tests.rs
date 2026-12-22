// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::ClippingProcessor;
use super::super::geom::*;
use ifc_lite_core::{DecodedEntity, EntityDecoder};

// #7292 / review4304598525: a cleaned-away sibling must not survive as a
// bounds-only rectangular opening in the real classification fallback.
struct MixedBoundsProducer7292;
impl crate::GeometryProcessor for MixedBoundsProducer7292 {
    fn process(&self, entity: &DecodedEntity, _decoder: &mut EntityDecoder,
        _schema: &ifc_lite_core::IfcSchema, _quality: crate::TessellationQuality) -> crate::Result<Mesh> {
        if entity.id == 10 {
            return Ok(crate::kernel::mesh_bridge::tris_to_mesh(
                &crate::kernel::arrangement::box_mesh([0.; 3], [1.; 3])));
        }
        let mut mesh = Mesh::new();
        mesh.positions = vec![4., 0., 0., 5., 0., 0., 6., 0., 0.];
        mesh.normals = vec![0.; 9];
        mesh.indices = vec![0, 1, 2];
        Ok(mesh)
    }
    fn supported_types(&self) -> Vec<ifc_lite_core::IfcType> {
        vec![ifc_lite_core::IfcType::IfcBlock]
    }
}

const MIXED_BOUNDS_OPENING_7292: &str = "
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#10=IFCBLOCK(#2,1.,1.,1.);
#13=IFCBLOCK(#2,1.,1.,1.);
#11=IFCSHAPEREPRESENTATION(#4,'Body','CSG',(#10,#13));
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#11));
#20=IFCOPENINGELEMENT('0000000000000000000001',$,'Opening',$,$,#3,#12,$,.OPENING.);
";

#[test]
fn issue_7292_cleaned_item_bounds_match_surviving_cutters() {
    for preserve_order in [false, true] {
        let mut decoder = EntityDecoder::new(MIXED_BOUNDS_OPENING_7292);
        let opening = decoder.decode_by_id(20).unwrap();
        let mut router = GeometryRouter::new();
        router.register(Box::new(MixedBoundsProducer7292));
        router.set_preserve_triangle_order(preserve_order);
        let cutters = router.get_opening_item_meshes_world(&opening, &mut decoder).unwrap();
        assert_eq!(cutters.len(), 1, "positive control: cleanup rejects the zero-area sibling");
        let bounds = router.get_opening_item_bounds_with_direction(&opening, &mut decoder).unwrap();
        assert_eq!(bounds.len(), cutters.len(), "removed faces must not leave an extra bound");
        assert_eq!(bounds[0].0, Point3::origin());
        assert_eq!(bounds[0].1, Point3::new(1., 1., 1.));
    }
}

#[test]
fn issue_7292_cleaned_item_cannot_be_resurrected_by_rectangular_fallback() {
    let valid_only = MIXED_BOUNDS_OPENING_7292.replace("(#10,#13)", "(#10)");
    for preserve_order in [false, true] {
        for source in [valid_only.as_str(), MIXED_BOUNDS_OPENING_7292] {
            let mut decoder = EntityDecoder::new(source);
            let opening = decoder.decode_by_id(20).unwrap();
            let mut router = GeometryRouter::new();
            router.register(Box::new(MixedBoundsProducer7292));
            router.set_preserve_triangle_order(preserve_order);
            let classified = crate::program::openings::classify(&opening, &[20], true, &router, &mut decoder).unwrap();
            assert_eq!(classified.len(), 1, "only the valid item may supply a cut");
            let CutterKind::Rectangular(min, max, _) = &classified[0] else {
                panic!("the valid box retains its ordinary rectangular bounds path");
            };
            assert_eq!(*min, Point3::origin());
            assert_eq!(*max, Point3::new(1., 1., 1.));
        }
    }
}

/// Append a quad, ordering its winding so the facet normal points along
/// `target`. Deriving the winding instead of hand-listing corner order keeps
/// the fixture self-checking: an outward-facing fixture cannot silently become
/// inward-wound and quietly change what the code under test sees.
fn push_quad(m: &mut Mesh, quad: [Point3<f64>; 4], target: Vector3<f64>) {
    let n = (quad[1] - quad[0])
        .cross(&(quad[2] - quad[0]))
        .try_normalize(1e-12)
        .expect("degenerate quad in fixture");
    let q = if n.dot(&target) > 0.0 {
        [quad[0], quad[1], quad[2], quad[3]]
    } else {
        [quad[3], quad[2], quad[1], quad[0]]
    };
    let nrm = target.normalize();
    let b = m.vertex_count() as u32;
    for p in &q {
        m.add_vertex(*p, nrm);
    }
    m.add_triangle(b, b + 1, b + 2);
    m.add_triangle(b, b + 2, b + 3);
}

/// A wall whose window hole is ALREADY cut into its Brep, the way Archicad
/// exports a wall exploded into layer parts (issue #3219). Wall x 0..6,
/// y 0..0.4 (thickness), z 0..3; hole x 2..4, z 0.5..2.5, straight through.
///
/// The hole's jamb facets at x = 2 and x = 4 face INTO the hole, because the
/// pier of host material continues past them. That is the whole point of the
/// fixture: those facets are coincident with a cutter that fills the hole, and
/// coincidence alone used to qualify them for the flush-cap push.
fn pre_cut_wall() -> Mesh {
    pre_cut_wall_with_slot(2.0)
}

/// The same wall carrying a hole of an arbitrary width `w`, centred on x = 3.
///
/// Parametric because a cutter shallower than the jamb pull-in only reaches the
/// pull-in at all if the host's hole is as thin as the cutter: with a wide hole
/// the cutter's caps float clear of every facet and classify `Free`.
fn pre_cut_wall_with_slot(w: f64) -> Mesh {
    let p = |x: f64, y: f64, z: f64| Point3::new(x, y, z);
    let (a, b) = (3.0 - w * 0.5, 3.0 + w * 0.5);
    let mut m = Mesh::with_capacity(96, 144);
    // Front (y = 0) and back (y = 0.4) skins, each an annulus around the hole.
    for (y, out) in [(0.0, Vector3::new(0.0, -1.0, 0.0)), (0.4, Vector3::new(0.0, 1.0, 0.0))] {
        push_quad(&mut m, [p(0.0, y, 0.0), p(6.0, y, 0.0), p(6.0, y, 0.5), p(0.0, y, 0.5)], out);
        push_quad(&mut m, [p(0.0, y, 2.5), p(6.0, y, 2.5), p(6.0, y, 3.0), p(0.0, y, 3.0)], out);
        push_quad(&mut m, [p(0.0, y, 0.5), p(a, y, 0.5), p(a, y, 2.5), p(0.0, y, 2.5)], out);
        push_quad(&mut m, [p(b, y, 0.5), p(6.0, y, 0.5), p(6.0, y, 2.5), p(b, y, 2.5)], out);
    }
    // Outer faces.
    push_quad(&mut m, [p(0.0, 0.0, 0.0), p(6.0, 0.0, 0.0), p(6.0, 0.4, 0.0), p(0.0, 0.4, 0.0)], Vector3::new(0.0, 0.0, -1.0));
    push_quad(&mut m, [p(0.0, 0.0, 3.0), p(6.0, 0.0, 3.0), p(6.0, 0.4, 3.0), p(0.0, 0.4, 3.0)], Vector3::new(0.0, 0.0, 1.0));
    push_quad(&mut m, [p(0.0, 0.0, 0.0), p(0.0, 0.4, 0.0), p(0.0, 0.4, 3.0), p(0.0, 0.0, 3.0)], Vector3::new(-1.0, 0.0, 0.0));
    push_quad(&mut m, [p(6.0, 0.0, 0.0), p(6.0, 0.4, 0.0), p(6.0, 0.4, 3.0), p(6.0, 0.0, 3.0)], Vector3::new(1.0, 0.0, 0.0));
    // Hole reveals: outward normal points INTO the void.
    push_quad(&mut m, [p(a, 0.0, 0.5), p(a, 0.4, 0.5), p(a, 0.4, 2.5), p(a, 0.0, 2.5)], Vector3::new(1.0, 0.0, 0.0));
    push_quad(&mut m, [p(b, 0.0, 0.5), p(b, 0.4, 0.5), p(b, 0.4, 2.5), p(b, 0.0, 2.5)], Vector3::new(-1.0, 0.0, 0.0));
    push_quad(&mut m, [p(a, 0.0, 0.5), p(b, 0.0, 0.5), p(b, 0.4, 0.5), p(a, 0.4, 0.5)], Vector3::new(0.0, 0.0, 1.0));
    push_quad(&mut m, [p(a, 0.0, 2.5), p(b, 0.0, 2.5), p(b, 0.4, 2.5), p(a, 0.4, 2.5)], Vector3::new(0.0, 0.0, -1.0));
    // Self-check before anyone trusts it: 6*0.4*3 minus the w*0.4*2 hole. The
    // SIGN is asserted, not just the magnitude - facet orientation is the
    // property these fixtures exist to exercise, so `.abs()` here would hide
    // exactly the mistake the check is for. `push_quad` winds from the `target`
    // normal, so a wrong normal in any one of these sixteen quads (twelve call
    // sites, four of them inside a two-pass loop) flips a face and nothing else
    // would say so.
    let want = 7.2 - 0.8 * w;
    let vol = mesh_signed_volume(&m);
    assert!(
        (vol - want).abs() < 1e-6,
        "pre_cut_wall_with_slot({w}) is malformed or inward-wound: \
         signed volume {vol:.6}, expected {want:+.6}"
    );
    m
}

/// A jamb pull-in must stay inside the cutter it is moving within.
///
/// Why the bound exists is stated once, on [`CutterFrame::shrink`]; repeating
/// it here would be two copies free to drift apart on the next tune of the
/// constant. What is local to this test is the fixture it needs.
///
/// The host must carry a slot as thin as the cutter for the clamp to be
/// reachable at all: with a wide hole the cutter's caps float clear of every
/// facet, classify `Free`, and never move. An earlier version of this test put
/// a thin cutter inside `pre_cut_wall`'s 2 m hole and passed with the clamp
/// deleted, testing nothing.
///
/// 2 mm is the one case that can fail: it collapses to zero width without the
/// clamp. 4 mm is exactly break-even (`cap_band` and `span * RING_BAND_FRACTION`
/// are both 1 mm), so it discriminates nothing on its own and is kept only as
/// the largest span where `span * 0.5` is still the right expectation, which is
/// what makes the 2 mm row's expectation non-arbitrary. Wider spans were
/// dropped: above 4 mm `.min` selects `cap_band` with or without the clamp, so
/// such a row could not discriminate. Note it would also need a DIFFERENT
/// expectation, `span - 2 * cap_band` rather than `span * 0.5`, so it cannot
/// simply be added to this loop.
#[test]
fn a_pull_in_never_inverts_a_shallow_cutter() {
    for span in [0.002_f64, 0.004] {
        let host = pre_cut_wall_with_slot(span);
        let cutter = GeometryRouter::make_box_mesh(
            Point3::new(3.0 - span * 0.5, -10.0, 0.5),
            Point3::new(3.0 + span * 0.5, 10.4, 2.5),
        );
        let ext = GeometryRouter::extend_opening_mesh_through_host(
            &cutter,
            &host,
            Vector3::new(1.0, 0.0, 0.0),
        );
        let (mn, mx) = ext.bounds();
        let remaining = (mx.x as f64) - (mn.x as f64);
        // Exactly half is the designed floor (a quarter per cap). The
        // tolerance is absolute in the COORDINATE, not relative to the span:
        // `Mesh` stores f32, so each cap position is quantized at ulp(3) =
        // 2.38e-7 and a width differenced from two of them can be off by 2 ulp
        // = 4.77e-7 however narrow the cutter is. Measured here: 7.25e-8 at
        // 2 mm, 3.32e-7 at 4 mm, both inside that bound and inside the 1e-6
        // tolerance. A COLLAPSED cutter fails this; an inverted one does not,
        // which is what the volume assertion below is for.
        // The oracle is signed VOLUME, not the AABB. No bounds-based assertion
        // can see a symmetric over-pull: at `shrink = 0.75 * span` the two caps
        // swap places (min-cap vertices land at `omn + 0.75*span`, max-cap ones
        // at `omn + 0.25*span`) and the AABB comes back bit-identical to the
        // correct `[3 - span/4, 3 + span/4]`. Width is sign-blind for the same
        // reason, being |span - 2*shrink|. Turning the box inside out flips the
        // volume's SIGN, which is the one reading that survives the swap.
        //
        // Both caps are jambs at both spans, and the bound is the binding term
        // at 2 mm and exactly break-even at 4 mm, so each cap pulls in by a
        // quarter of the span either way: a box of `span/2` by 20.4 by 2.0.
        let (want_lo, want_hi) = (3.0 - span * 0.25, 3.0 + span * 0.25);
        assert!(
            ((mn.x as f64) - want_lo).abs() <= 1.0e-6
                && ((mx.x as f64) - want_hi).abs() <= 1.0e-6,
            "span {span}: caps at {:.9} .. {:.9}, expected {want_lo:.9} .. \
             {want_hi:.9} (width {remaining:.9})",
            mn.x,
            mx.x
        );
        // 20.4 deep in y (-10 .. 10.4), 2.0 tall in z (0.5 .. 2.5).
        let want_vol = span * 0.5 * 20.4 * 2.0;
        let vol = mesh_signed_volume(&ext);
        assert!(
            (vol - want_vol).abs() <= want_vol * 1.0e-3,
            "span {span}: cutter volume {vol:.9}, expected {want_vol:.9}; a \
             NEGATIVE value means the caps swapped and the box is inside out"
        );
    }
}

/// A coincident facet only votes on a cap if it sits UNDER the opening's
/// footprint. On a multi-body host a large plate lying in the same plane but
/// somewhere else entirely would otherwise outvote the real cap by area and
/// suppress a push that #1007 needs.
///
/// Slab 2 x 1 x 0.4 pierced from below; a 10 x 10 plate rests in the same
/// z = 0.4 plane but starts 3.5 m away. The plate's underside faces -z and is
/// 50x the cap's area, so an unrestricted area tally reads the exit cap as
/// re-entrant and skips the clearance push entirely.
#[test]
fn remote_coplanar_facet_does_not_outvote_a_local_exit_cap() {
    let slab = GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(2.0, 1.0, 0.4));
    let plate = GeometryRouter::make_box_mesh(Point3::new(5.0, 0.0, 0.4), Point3::new(15.0, 10.0, 0.6));
    let mut host = slab.clone();
    host.merge(&plate);
    let (inner, outer) = (-0.5, 0.4);
    let cutter = GeometryRouter::make_box_mesh(Point3::new(0.5, 0.25, inner), Point3::new(1.5, 0.75, outer));
    let span = outer - inner;

    let extended =
        GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, Vector3::new(0.0, 0.0, 1.0));
    let clearance = extended.bounds().1.z as f64 - outer;

    assert!(
        clearance > 0.1 * span,
        "a remote coplanar facet must not outvote the local exit cap; the cap was \
         pushed clear by only {clearance:.4} of a {span:.4} span"
    );
}

/// Issue #3219. A cutter that exactly fills a hole the host ALREADY carries
/// must remove nothing, whatever axis the frame inference handed us.
///
/// `dir` here is the wall RUN, which is what `infer_opening_frame` picks for
/// the reporter's openings (they are 44 m deep and 1.21 m wide, and the
/// no-extrusion-direction branch picks the smallest extent). Before the exit-cap
/// sign test, both jambs read as flush caps and were each pushed `0.30 * span`
/// into the pier beside them, removing 2 * 0.6 * 0.4 * 2.0 = 0.96 m3 of wall
/// that no authored opening ever occupied.
///
/// This is the assertion shape the void suite lacked. Its existing tests
/// ray-cast "the wall has a hole", which is monotone in the cut: it passes just
/// as happily when the hole is far too wide. Removed-volume-equals-zero is
/// two-sided, so it bounds the cut hole against the authored one.
#[test]
fn flush_cap_is_not_pushed_into_a_pre_cut_jamb() {
    let host = pre_cut_wall();
    let cutter = GeometryRouter::make_box_mesh(Point3::new(2.0, -10.0, 0.5), Point3::new(4.0, 10.4, 2.5));
    let dir = Vector3::new(1.0, 0.0, 0.0);

    let extended = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, dir);
    let clipper = ClippingProcessor::new();
    let before = mesh_signed_volume(&host).abs();
    // A rejection leaves the host as it is, which removes nothing.
    let removed = clipper
        .subtract_mesh(&host, &extended)
        .into_mesh()
        .map_or(0.0, |cut| before - mesh_signed_volume(&cut).abs());

    assert!(
        removed.abs() < 1.0e-3,
        "a cutter that exactly fills a hole the host already carries must remove \
         nothing; removed {removed:.4} m3 (the flush-cap pad ate the piers)"
    );
}

/// The other side of the same gate: a cap the opening genuinely EXITS through
/// still gets its clearance push, which is what issue #1007 / host #1112 needs
/// to avoid a high-aspect rim sliver at the exit seam. A pocket's floating
/// inner cap still must not move, or the pocket becomes a through-hole
/// (wall #552611).
///
/// The clearance is asserted as a BAND relative to the opening's own span, not
/// as the 0.30 constant, so retuning inside the measured clean band stays legal
/// while pad = 0 and a runaway pad both fail.
#[test]
fn flush_cap_on_a_genuine_exit_is_still_pushed_clear() {
    let slab = GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(2.0, 1.0, 0.4));
    // Pocket: outer cap flush with the slab's top face, inner cap floating.
    let (inner, outer) = (0.15, 0.4);
    let pocket = GeometryRouter::make_box_mesh(Point3::new(0.5, 0.25, inner), Point3::new(1.5, 0.75, outer));
    let span = outer - inner;

    let extended =
        GeometryRouter::extend_opening_mesh_through_host(&pocket, &slab, Vector3::new(0.0, 0.0, 1.0));
    let (mn, mx) = extended.bounds();
    let (new_inner, new_outer) = (mn.z as f64, mx.z as f64);

    let clearance = new_outer - outer;
    assert!(
        clearance > 0.1 * span && clearance < 1.0 * span,
        "an exit cap must be pushed clear of the surface by an opening-relative \
         margin; clearance {clearance:.4} is outside (0.1, 1.0) x span {span:.4}"
    );
    assert!(
        (new_inner - inner).abs() < 1.0e-6,
        "the floating inner cap must not move, or the pocket becomes a through-hole; \
         moved from {inner:.4} to {new_inner:.4}"
    );
}

/// The cap rings are read within `ring_band` of each cap, floored at 1 um.
/// Under 2 um of span the floored bands overlap, so every vertex of a
/// sub-micrometre pocket fell in the exit cap's ring: the whole cutter was
/// translated out of the slab instead of its exit cap being pushed clear, and
/// its floor left the slab. (The floor, within the flush band of the slab's
/// face, may still be pulled a quarter-span into the void as a jamb.)
#[test]
fn a_sub_micrometre_pocket_keeps_its_floor_when_its_exit_cap_is_pushed() {
    let slab = GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(2.0, 1.0, 0.4));
    let pocket = GeometryRouter::make_box_mesh(Point3::new(0.5, 0.25, 0.4 - 5.0e-7), Point3::new(1.5, 0.75, 0.4));
    let (before, top) = pocket.bounds();
    let extended =
        GeometryRouter::extend_opening_mesh_through_host(&pocket, &slab, Vector3::new(0.0, 0.0, 1.0));
    let (mn, mx) = extended.bounds();
    assert!(mx.z > top.z + 1.0e-3, "premise: the exit cap is pushed clear ({} -> {})", top.z, mx.z);
    assert!(
        mn.z >= before.z && mn.z < top.z,
        "the floor stays within the authored pocket: {} -> {} (top {})",
        before.z,
        mn.z,
        top.z
    );
}

/// A closed prism over the CCW `footprint`, `z0..z1`. Each cap is a fan from
/// the footprint's centroid (`fan`) or from its first corner.
fn prism(footprint: &[(f64, f64)], z0: f64, z1: f64, fan: [bool; 2]) -> Mesh {
    let mut m = Mesh::new();
    let n = Vector3::new(0.0, 0.0, 1.0);
    let k = footprint.len() as u32;
    for &z in &[z0, z1] {
        for &(x, y) in footprint {
            m.add_vertex(Point3::new(x, y, z), n);
        }
    }
    let c = footprint.iter().fold((0.0, 0.0), |a, p| (a.0 + p.0, a.1 + p.1));
    let c = (c.0 / k as f64, c.1 / k as f64);
    for i in 0..k {
        let j = (i + 1) % k;
        m.add_triangle(i, j, k + j);
        m.add_triangle(i, k + j, k + i);
    }
    for (cap, (z, base, up)) in [(z0, 0, false), (z1, k, true)].into_iter().enumerate() {
        let tri = |m: &mut Mesh, a: u32, b: u32, c: u32| if up { m.add_triangle(a, b, c) } else { m.add_triangle(a, c, b) };
        if fan[cap] {
            let centre = m.vertex_count() as u32;
            m.add_vertex(Point3::new(c.0, c.1, z), n);
            for i in 0..k {
                tri(&mut m, centre, base + i, base + (i + 1) % k);
            }
        } else {
            for i in 1..k - 1 {
                tri(&mut m, base, base + i, base + i + 1);
            }
        }
    }
    m
}

/// Cap triangles lying on the plane `z`.
fn caps_at(m: &Mesh, z: f32) -> usize {
    m.indices.chunks_exact(3).filter(|t| t.iter().all(|&i| m.positions[i as usize * 3 + 2] == z)).count()
}

const SQUARE: [(f64, f64); 4] = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];

/// Two prisms glued cap-to-cap at z = 0 whose shared caps are triangulated
/// differently: a centre fan against two diagonal triangles. The membrane is
/// the whole shared square, so both caps go. Read from triangle centroids,
/// the fan's centroid box was wider than the diagonals' and its four
/// triangles were kept, half a membrane inside the cutter.
#[test]
fn remove_internal_membrane_removes_both_differently_triangulated_caps() {
    let mut cutter = prism(&SQUARE, -1.0, 0.0, [false, true]);
    cutter.merge(&prism(&SQUARE, 0.0, 1.0, [false, false]));
    assert_eq!(caps_at(&cutter, 0.0), 6, "premise: a 4-triangle fan and a 2-triangle cap at z = 0");
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(caps_at(&out, 0.0), 0, "the whole membrane goes, not one side of it");
    assert_eq!(out.triangle_count(), cutter.triangle_count() - 6);
}

/// One-triangle caps have a point for a centroid box, so their overlap never
/// reached the 1 mm minimum and the membrane of two glued triangular prisms
/// was never removed.
#[test]
fn remove_internal_membrane_removes_one_triangle_caps() {
    let triangle = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0)];
    let mut cutter = prism(&triangle, -1.0, 0.0, [false, false]);
    cutter.merge(&prism(&triangle, 0.0, 1.0, [false, false]));
    assert_eq!(caps_at(&cutter, 0.0), 2, "premise: one cap triangle per prism at z = 0");
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(caps_at(&out, 0.0), 0);
}

/// A stepped cutter (a narrow prism standing on a wide one) has caps facing
/// both ways at the step, overlapping where the narrow one stands. The wide
/// cap is not split there, so removing the narrow side alone would open the
/// cutter: the step is a real face, and both caps stay. This guards the
/// per-region rule: the wide cap covers the narrow one, but part of the wide
/// cap is uncovered, so their shared region stays; removing covered triangles
/// one by one would take the narrow cap.
#[test]
fn remove_internal_membrane_keeps_the_step_of_a_stepped_cutter() {
    let wide = [(0.0, 0.0), (2.0, 0.0), (2.0, 1.0), (0.0, 1.0)];
    let mut cutter = prism(&wide, -1.0, 0.0, [false, false]);
    cutter.merge(&prism(&SQUARE, 0.0, 1.0, [false, false]));
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(out.indices, cutter.indices, "no cap at the step is removed");
}

/// The lower prism twice and one upper prism, glued at z = 0. Every cap repeats
/// an opposite one, so all are covered and no outline differs, but two caps
/// face up and one down: removing all three leaves the doubled lower walls
/// open against single upper ones. Only the equal-area rule sees that. The
/// second cutter is far out, where rounding could move more area than the caps
/// have, so its allowance must stay below the half a doubled cap makes.
#[test]
fn remove_internal_membrane_keeps_the_seam_of_a_doubled_solid() {
    let ring: Vec<(f64, f64)> = (0..72)
        .map(|i| {
            let a = std::f64::consts::TAU * i as f64 / 72.0;
            (1000.0 + 0.05 * a.cos(), 1000.0 + 0.05 * a.sin())
        })
        .collect();
    for (footprint, half, seam) in [(&SQUARE[..], 1.0, 6), (&ring[..], 5.0, 210)] {
        let mut cutter = prism(footprint, -half, 0.0, [false, false]);
        cutter.merge(&prism(footprint, -half, 0.0, [false, false]));
        cutter.merge(&prism(footprint, 0.0, half, [false, false]));
        assert_eq!(
            caps_at(&cutter, 0.0),
            seam,
            "premise: the lower cap twice, the upper once"
        );
        let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
        assert_eq!(
            out.indices, cutter.indices,
            "caps that do not pair up are not a membrane"
        );
    }
}

/// Two triangular prisms whose facing caps slope 10 degrees in opposite
/// directions, crossing at the height of their centroids: on one side of that
/// line they overlap, on the other they leave a gap. Seen along the axis the
/// caps repeat each other, with equal areas, one bucket and one outline. Only
/// the plane check in `CapFace::holds` keeps them.
#[test]
fn remove_internal_membrane_keeps_caps_that_cross() {
    let (footprint, n) = (
        [(0.0, 0.0), (1.0, 0.0), (0.5, 0.75)],
        Vector3::new(0.0, 0.0, 1.0),
    );
    let mut cutter = Mesh::new();
    for upper in [false, true] {
        let base = cutter.vertex_count() as u32;
        for top in [false, true] {
            for (x, y) in footprint {
                let slope = (y - 0.25) * 10.0_f64.to_radians().tan();
                let z = match (upper, top) {
                    (false, false) => -1.0,
                    (false, true) => slope,
                    (true, false) => -slope,
                    (true, true) => 1.0,
                };
                cutter.add_vertex(Point3::new(x, y, z), n);
            }
        }
        for i in 0..3 {
            let j = (i + 1) % 3;
            cutter.add_triangle(base + i, base + j, base + 3 + j);
            cutter.add_triangle(base + i, base + 3 + j, base + 3 + i);
        }
        cutter.add_triangle(base, base + 2, base + 1);
        cutter.add_triangle(base + 3, base + 4, base + 5);
    }
    let out = GeometryRouter::remove_internal_membrane(&cutter, n);
    assert_eq!(
        out.indices, cutter.indices,
        "caps on different planes are not a membrane"
    );
}

/// A single sheared solid (a skylight in a pitched roof): a 1.0 x 2.4 m
/// rectangle in a plane rising 20 degrees, extruded 0.2912 m straight up, so
/// its caps sit 20 degrees off the axis. At that depth (a third of the rise)
/// the upper half of the bottom cap and the lower half of the top cap fall
/// into one middle bucket. Each half's vertex box is the whole rectangle and
/// the areas match, so both were taken for a membrane and the cutter's true
/// end caps were deleted. They lie on different planes and cover
/// complementary halves, so nothing is covered.
#[test]
fn remove_internal_membrane_keeps_the_end_caps_of_a_sheared_solid() {
    let rise = 20.0_f64.to_radians().tan();
    let (w, h) = (1.0, 2.4);
    let depth = h * rise / 3.0;
    let n = Vector3::new(0.0, 0.0, 1.0);
    let mut cutter = Mesh::new();
    for dz in [0.0, depth] {
        for (x, y) in [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)] {
            cutter.add_vertex(Point3::new(12.0 + x, 7.0 + y, 3.0 + y * rise + dz), n);
        }
    }
    for i in 0..4 {
        let j = (i + 1) % 4;
        cutter.add_triangle(i, j, 4 + j);
        cutter.add_triangle(i, 4 + j, 4 + i);
    }
    for t in [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7]] {
        cutter.add_triangle(t[0], t[1], t[2]);
    }
    let out = GeometryRouter::remove_internal_membrane(&cutter, n);
    assert_eq!(out.indices, cutter.indices, "a single solid has no membrane");
}

/// Two triangular prisms stacked on complementary halves of a square meet at
/// z = 0 with caps facing both ways, each one's vertex box the whole square
/// and of equal area. They touch only along the diagonal, so neither cap is
/// covered by the other and both stay.
#[test]
fn remove_internal_membrane_keeps_the_caps_of_complementary_stacked_prisms() {
    let mut cutter = prism(&[(0.0, 0.0), (1.0, 0.0), (0.0, 1.0)], -1.0, 0.0, [false, false]);
    cutter.merge(&prism(&[(1.0, 0.0), (1.0, 1.0), (0.0, 1.0)], 0.0, 1.0, [false, false]));
    assert_eq!(caps_at(&cutter, 0.0), 2, "premise: one cap triangle per prism at z = 0");
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(out.indices, cutter.indices, "caps that only share an edge are not a membrane");
}

/// Glued circular prisms far from the origin (a strip cap against a fan, as
/// f32 positions 12 km out): the whole membrane still goes, so the 1e-4
/// relative area rule tolerates the rounding of differently triangulated caps.
#[test]
fn remove_internal_membrane_removes_a_far_differently_triangulated_disk() {
    let ring: Vec<(f64, f64)> = (0..24)
        .map(|i| {
            let a = std::f64::consts::TAU * i as f64 / 24.0;
            (12_345.0 + 0.05 * a.cos(), 12_345.0 + 0.015 * a.sin())
        })
        .collect();
    let mut cutter = prism(&ring, -0.2, 0.0, [false, true]);
    cutter.merge(&prism(&ring, 0.0, 0.25, [false, false]));
    assert_eq!(caps_at(&cutter, 0.0), 24 + 22, "premise: a 24-triangle fan and a 22-triangle strip");
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(caps_at(&out, 0.0), 0, "the whole membrane goes");
}

/// Two congruent unit-square prisms glued at z = 0 with the same diagonals,
/// the upper one shifted 1/16 in x. Every interior sample of each seam
/// triangle lies on its opposite partner and the areas match, but the strips
/// x < 1/16 and x > 1 are covered by one side only: removing the seam opens
/// the cutter. The corner samples see the overhang, so nothing goes.
#[test]
fn remove_internal_membrane_keeps_the_caps_of_shifted_congruent_prisms() {
    let shifted: Vec<(f64, f64)> = SQUARE.iter().map(|&(x, y)| (x + 1.0 / 16.0, y)).collect();
    let mut cutter = prism(&SQUARE, -1.0, 0.0, [false, false]);
    cutter.merge(&prism(&shifted, 0.0, 1.0, [false, false]));
    assert_eq!(caps_at(&cutter, 0.0), 4, "premise: two cap triangles per prism at z = 0");
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(out.indices, cutter.indices, "an overhanging cap is not a membrane");
}

/// Two laterally separate steps at z = 0, mirrored: a narrow prism on a wide
/// one, and beside it a wide prism on a narrow one. Each step's narrow cap is
/// covered by its own wide cap, one facing down and one up, so summed over the
/// bucket the two imbalances cancelled and both narrow caps went, opening both
/// steps. Judged per region, each step keeps its faces.
#[test]
fn remove_internal_membrane_keeps_two_mirrored_steps_in_one_bucket() {
    let wide = [(0.0, 0.0), (2.0, 0.0), (2.0, 1.0), (0.0, 1.0)];
    let far = |fp: &[(f64, f64)]| fp.iter().map(|&(x, y)| (x + 5.0, y)).collect::<Vec<_>>();
    let mut cutter = prism(&wide, -1.0, 0.0, [false, false]);
    cutter.merge(&prism(&SQUARE, 0.0, 1.0, [false, false]));
    cutter.merge(&prism(&far(&SQUARE), -1.0, 0.0, [false, false]));
    cutter.merge(&prism(&far(&wide), 0.0, 1.0, [false, false]));
    assert_eq!(caps_at(&cutter, 0.0), 8, "premise: two cap triangles per prism at z = 0");
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(out.indices, cutter.indices, "no step face is removed");
}

/// Identical glued 1500-gon caps (1498 triangles a side, past the pair
/// budget): each triangle repeats an opposite one exactly, so the whole
/// membrane goes without sampling, as it did before the coverage test.
#[test]
fn remove_internal_membrane_removes_identical_caps_past_the_pair_budget() {
    let ring: Vec<(f64, f64)> = (0..1500)
        .map(|i| {
            let a = std::f64::consts::TAU * i as f64 / 1500.0;
            (0.4 * a.cos(), 0.4 * a.sin())
        })
        .collect();
    let mut cutter = prism(&ring, -0.2, 0.0, [false, false]);
    cutter.merge(&prism(&ring, 0.0, 0.25, [false, false]));
    assert_eq!(caps_at(&cutter, 0.0), 2 * 1498, "premise: 1498 cap triangles per prism at z = 0");
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(caps_at(&out, 0.0), 0, "the whole membrane goes");
    assert_eq!(out.triangle_count(), cutter.triangle_count() - 2 * 1498);
}

/// A closed prism `z0..z1` over `outline` (counter-clockwise seen from +z
/// unless `flip`), its caps triangulated by `tris`.
fn outline_prism(outline: &[(f64, f64)], tris: &[[u32; 3]], z0: f64, z1: f64, flip: bool) -> Mesh {
    let (mut m, n, k) = (Mesh::new(), Vector3::new(0.0, 0.0, 1.0), outline.len() as u32);
    for z in [z0, z1] {
        for &(x, y) in outline {
            m.add_vertex(Point3::new(x, y, z), n);
        }
    }
    let ccw = |a: u32, b: u32, c: u32| if flip { [a, c, b] } else { [a, b, c] };
    let mut add = |[a, b, c]: [u32; 3]| m.add_triangle(a, b, c);
    for i in 0..k {
        let j = (i + 1) % k;
        add(ccw(i, j, k + j));
        add(ccw(i, k + j, k + i));
    }
    for &[a, b, c] in tris {
        add(ccw(a, c, b));
        add(ccw(k + a, k + b, k + c));
    }
    m
}

/// A unit square notched `d x d` in the middle of its left edge (`mirror`:
/// its right edge), as a prism `z0..z1`.
fn notched_prism(d: f64, mirror: bool, z0: f64, z1: f64) -> Mesh {
    let (lo, hi) = (0.5 - d / 2.0, 0.5 + d / 2.0);
    let outline = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0), (0.0, hi), (d, hi), (d, lo), (0.0, lo)];
    let outline: Vec<(f64, f64)> = outline.iter().map(|&(x, y)| (if mirror { 1.0 - x } else { x }, y)).collect();
    outline_prism(&outline, &[[0, 1, 6], [6, 1, 5], [5, 1, 2], [5, 2, 3], [5, 3, 4], [0, 6, 7]], z0, z1, mirror)
}

/// Two prisms glued at z = 0: a unit square notched on its left edge below,
/// its mirror (notched on the right) above. The caps have equal area and the
/// same box, and every interior or inset-corner sample of either seam lands on
/// the other, but each notch leaves a `d x d` square covered by one side
/// only: removing the seam opens the cutter there. The upper cap's notch
/// edges are probed outward, find the lower cap and no upper one, and the
/// seam stays.
#[test]
fn remove_internal_membrane_keeps_caps_notched_on_opposite_edges() {
    for d in [0.02, 0.05, 0.1] {
        let mut cutter = notched_prism(d, false, -1.0, 0.0);
        cutter.merge(&notched_prism(d, true, 0.0, 1.0));
        assert_eq!(caps_at(&cutter, 0.0), 12, "premise: six cap triangles per prism at z = 0 (d = {d})");
        let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
        assert_eq!(out.indices, cutter.indices, "caps with different outlines are not a membrane (d = {d})");
    }
}

/// Two unit squares notched `d x d` on the left edge, glued at z = 0. The
/// lower cap fills the notch's lower inner corner with a right triangle of
/// leg `c`, the upper cap (mirrored in y) its upper inner corner. Equal
/// areas, every sample covered, and the midpoint of every edge probed lands
/// outside both, so the seam was welded with two `c`-leg holes. The edges
/// whose outlines differ are now probed near their ends too.
#[test]
fn remove_internal_membrane_keeps_caps_whose_notch_corners_are_filled_apart() {
    for (d, c) in [(0.3, 0.08), (0.3, 0.05), (0.2, 0.05), (0.1, 0.03), (0.3, 0.2)] {
        let (lo, hi) = (0.5 - d / 2.0, 0.5 + d / 2.0);
        let outline = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0), (0.0, hi), (d, hi), (d, lo + c), (d - c, lo), (0.0, lo)];
        let tris = [[0, 1, 7], [0, 7, 8], [7, 1, 6], [6, 1, 2], [6, 2, 5], [5, 2, 3], [5, 3, 4]];
        let mirrored: Vec<(f64, f64)> = outline.iter().map(|&(x, y)| (x, 1.0 - y)).collect();
        let mut cutter = outline_prism(&outline, &tris, -1.0, 0.0, false);
        cutter.merge(&outline_prism(&mirrored, &tris, 0.0, 1.0, true));
        assert_eq!(caps_at(&cutter, 0.0), 14, "premise: seven cap triangles per prism at z = 0 (d = {d}, c = {c})");
        let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
        assert_eq!(out.indices, cutter.indices, "caps with different outlines are not a membrane (d = {d}, c = {c})");
    }
}

/// A true membrane (a centre fan against two diagonals) with an unrelated
/// down-facing cap beside it on the same plane. The membrane has the same
/// outline on both sides and goes whole; the neighbour covers nothing and
/// stays. Probing every edge read the neighbour, just past the membrane's
/// shared edge, as an overhang and kept part of the membrane.
#[test]
fn remove_internal_membrane_removes_a_membrane_beside_an_unrelated_cap() {
    let mut cutter = prism(&SQUARE, -1.0, 0.0, [false, true]);
    cutter.merge(&prism(&SQUARE, 0.0, 1.0, [false, false]));
    let beside: Vec<(f64, f64)> = SQUARE.iter().map(|&(x, y)| (x + 1.0, y)).collect();
    cutter.merge(&prism(&beside, 0.0, 1.0, [false, false]));
    assert_eq!(caps_at(&cutter, 0.0), 8, "premise: a 4-triangle fan, 2 diagonals and the neighbour's 2");
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(caps_at(&out, 0.0), 2, "only the neighbour's cap is left");
}

/// The same notched square on both sides of the seam, triangulated the same
/// way: the outlines agree, so the notch is no reason to keep the membrane.
#[test]
fn remove_internal_membrane_removes_identically_notched_caps() {
    let mut cutter = notched_prism(0.1, false, -1.0, 0.0);
    cutter.merge(&notched_prism(0.1, false, 0.0, 1.0));
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(caps_at(&out, 0.0), 0, "the whole membrane goes");
}

/// A unit square glued to the same square turned 0.5 degrees about its centre,
/// on a 2 m deep cutter. The turned corners overhang the lower square by about
/// 4 mm. The corners used to be sampled a bucket cell (1 cm here) in, which
/// missed that, and the seam was welded with cracks at the corners. Sampled
/// at most 1 mm in, they see it, and the seam stays.
#[test]
fn remove_internal_membrane_keeps_a_slightly_turned_cap_on_a_deep_cutter() {
    let (s, c) = 0.5_f64.to_radians().sin_cos();
    let turned: Vec<(f64, f64)> =
        SQUARE.iter().map(|&(x, y)| (0.5 + (x - 0.5) * c - (y - 0.5) * s, 0.5 + (x - 0.5) * s + (y - 0.5) * c)).collect();
    let mut cutter = prism(&SQUARE, -1.0, 0.0, [false, false]);
    cutter.merge(&prism(&turned, 0.0, 1.0, [false, true]));
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(out.indices, cutter.indices, "a turned cap is not a membrane");
}

/// A round 100 mm opening of two solids glued at z = 0, one outline a 36-gon
/// and the other the same outline with its coordinates rounded to 6 decimals,
/// as a polyline would write it. The two caps differ by a few f32 steps, which
/// their thin triangles do not take within the 1e-4 area rule, so part of the
/// seam was kept, a closed double layer inside the opening.
#[test]
fn remove_internal_membrane_removes_a_seam_whose_outlines_are_rounded_apart() {
    let ring = |c: f64, written: fn(f64) -> f64| -> Vec<(f64, f64)> {
        let at = |a: f64| (c + written(0.05 * a.cos()), c + written(0.05 * a.sin()));
        (0..36)
            .map(|i| at(std::f64::consts::TAU * i as f64 / 36.0))
            .collect()
    };
    for c in [
        0.0,
        0.3,
        1.0,
        1.137123456789,
        2.234567890123,
        10.0,
        43.3,
        137.3,
    ] {
        let mut cutter = prism(&ring(c, |x| x), -0.2, 0.0, [false, false]);
        cutter.merge(&prism(
            &ring(c, |x| (x * 1.0e6).round() / 1.0e6),
            0.0,
            0.2,
            [false, false],
        ));
        assert_eq!(
            caps_at(&cutter, 0.0),
            68,
            "premise: 34 cap triangles per prism at z = 0 (centre {c})"
        );
        let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
        assert_eq!(
            caps_at(&out, 0.0),
            0,
            "the whole membrane goes (centre {c})"
        );
    }
}

/// Two unit squares glued at z = 0, two corners of the upper one a single f32
/// step lower in x. The probe near the end of the shared diagonal lands on the
/// square's edge, where that step decided which cap holds it: the whole seam
/// was read as an overhang and kept.
#[test]
fn remove_internal_membrane_removes_a_seam_one_f32_step_apart() {
    let step = (10.0_f32 - f32::from_bits(10.0_f32.to_bits() - 1)) as f64;
    let lower: Vec<(f64, f64)> = SQUARE.iter().map(|&(x, y)| (x + 10.0, y + 10.0)).collect();
    let mut upper = lower.clone();
    upper[0].0 -= step;
    upper[1].0 -= step;
    let mut cutter = prism(&lower, -0.2, 0.0, [false, false]);
    cutter.merge(&prism(&upper, 0.0, 0.2, [false, false]));
    assert_ne!(
        cutter.positions[12], cutter.positions[24],
        "premise: the outlines differ"
    );
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(caps_at(&out, 0.0), 0, "the whole membrane goes");
}

/// A single sheared solid thinner than a bucket cell: a 1 m wide rectangle in a
/// tilted plane, extruded a few millimetres straight up. Its two end caps lie
/// that close together, have one outline and face apart, as a glued seam's two
/// caps do, and all four triangles were removed. What tells them apart is that
/// the solid lies between them, whichever way its triangles are wound.
#[test]
fn remove_internal_membrane_keeps_the_end_caps_of_a_thin_sheared_solid() {
    let n = Vector3::new(0.0, 0.0, 1.0);
    let mut opened = Vec::new();
    for (at, degrees, length, depth) in [
        (12.0, 25.0_f64, 4.5, 0.005),
        (12.0, 25.0, 4.5, 0.002),
        (12.0, 25.0, 4.5, 0.0003),
        (12.0, 25.0, 1.2, 0.001),
        (12.0, 20.0, 8.0, 0.005),
        (12.0, 15.0, 8.0, 0.005),
        (12.0, 15.0, 4.5, 0.002),
        (12.0, 10.0, 6.0, 0.002),
        (12.0, 5.0, 8.0, 0.001),
        (400.0, 25.0, 4.5, 0.0003),
        (900.0, 25.0, 4.5, 0.0005),
    ] {
        let rise = degrees.to_radians().tan();
        let mut cutter = Mesh::new();
        for dz in [0.0, depth] {
            for (x, y) in [(0.0, 0.0), (1.0, 0.0), (1.0, length), (0.0, length)] {
                cutter.add_vertex(Point3::new(at + x, at + y, y * rise + dz), n);
            }
        }
        for i in 0..4 {
            let j = (i + 1) % 4;
            cutter.add_triangle(i, j, 4 + j);
            cutter.add_triangle(i, 4 + j, 4 + i);
        }
        for t in [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7]] {
            cutter.add_triangle(t[0], t[1], t[2]);
        }
        for (winding, cutter) in [
            ("outward", cutter.clone()),
            ("inward", flip_winding(&cutter)),
        ] {
            let out = GeometryRouter::remove_internal_membrane(&cutter, n);
            if out.indices != cutter.indices {
                opened.push((at, degrees, length, depth, winding));
            }
        }
    }
    assert!(opened.is_empty(), "lost their end caps: {opened:?}");
}

/// Two unit squares glued at z = 0 on a 2 m deep cutter, their caps 2 mm apart.
/// With a gap between the solids that is still one seam (a bucket cell is 1 cm
/// here) and goes. When the solids overlap by 2 mm instead, each cap lies inside
/// the other solid, and both stay. Winding every triangle inward changes
/// neither.
#[test]
fn remove_internal_membrane_allows_a_gap_but_not_an_overlap() {
    for (upper, left) in [(0.002, 0), (-0.002, 6)] {
        let mut cutter = prism(&SQUARE, -1.0, 0.0, [false, true]);
        cutter.merge(&prism(&SQUARE, upper, 1.0, [false, false]));
        for cutter in [cutter.clone(), flip_winding(&cutter)] {
            let out =
                GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
            assert_eq!(
                out.triangle_count(),
                cutter.triangle_count() - 6 + left,
                "upper solid from z = {upper}"
            );
        }
    }
}

/// Seam triangles that [`GeometryRouter::remove_internal_membrane`] leaves, of
/// how many, when a prism over `upper` stands on one over `lower` at z = 0.
fn seam_left(lower: &[(f64, f64)], upper: &[(f64, f64)], half: f64, fan: bool) -> (usize, usize) {
    let mut cutter = prism(lower, -half, 0.0, [false, fan]);
    cutter.merge(&prism(upper, 0.0, half, [false, false]));
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    (caps_at(&out, 0.0), caps_at(&cutter, 0.0))
}

/// A regular `n`-gon of radius `r` centred at `(c, c)`.
fn ring(c: f64, r: f64, n: usize) -> Vec<(f64, f64)> {
    let angle = |i: usize| std::f64::consts::TAU * i as f64 / n as f64;
    (0..n)
        .map(|i| (c + r * angle(i).cos(), c + r * angle(i).sin()))
        .collect()
}

/// `outline` with each coordinate one f32 step down, kept or one step up, in a
/// fixed pattern. Takes positive coordinates.
fn one_step_apart(outline: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let step = |x: f64, by: usize| f32::from_bits((x as f32).to_bits() + by as u32 - 1) as f64;
    let moved = |(i, &(x, y)): (usize, &(f64, f64))| (step(x, (i + 2) % 3), step(y, (2 * i) % 3));
    outline.iter().enumerate().map(moved).collect()
}

/// Near the origin, f32 steps are finer than the digits a file writes. A round
/// opening against the same circle written with 5 or 4 decimals, and a
/// rectangle against one up to 0.1 mm larger on every side, kept the seam in
/// whole or in part.
#[test]
fn remove_internal_membrane_removes_a_seam_written_with_fewer_digits() {
    let mut kept = Vec::new();
    for (r, digits) in [(0.05, 1.0e5), (0.05, 1.0e4), (0.15, 1.0e5), (0.15, 1.0e4)] {
        for c in [0.0, 1.3, 20.0] {
            let written: Vec<(f64, f64)> = ring(0.0, r, 36)
                .iter()
                .map(|p| {
                    (
                        c + (p.0 * digits).round() / digits,
                        c + (p.1 * digits).round() / digits,
                    )
                })
                .collect();
            let (left, seam) = seam_left(&ring(c, r, 36), &written, 0.2, false);
            assert_eq!(seam, 68, "premise: 34 cap triangles per prism at z = 0");
            if left != 0 {
                kept.push(format!("radius {r}, 1/{digits} at {c}: {left} of {seam}"));
            }
        }
    }
    for c in [0.0, 137.0, 900.0] {
        for e in [2.0e-5, 5.0e-5, 1.0e-4] {
            let rectangle = |e: f64| {
                [(-e, -e), (1.0 + e, -e), (1.0 + e, 1.2 + e), (-e, 1.2 + e)]
                    .map(|(x, y)| (c + x, c + y))
            };
            let (left, seam) = seam_left(&rectangle(0.0), &rectangle(e), 0.2, false);
            if left != 0 {
                kept.push(format!("rectangle {e} larger at {c}: {left} of {seam}"));
            }
        }
    }
    assert!(kept.is_empty(), "seam triangles left: {kept:#?}");
}

/// Two outlines one f32 step apart, hundreds of metres from the origin. The
/// corner sample of a thin triangle lies closer to the outline than that step
/// moves it, so it missed the opposite cap, and the seam stayed in whole or in
/// part.
#[test]
fn remove_internal_membrane_removes_a_seam_one_f32_step_apart_far_out() {
    let (s, k) = 0.3_f64.sin_cos();
    let turned = |c: f64| -> Vec<(f64, f64)> {
        [(-3.0, -0.15), (3.0, -0.15), (3.0, 0.15), (-3.0, 0.15)]
            .map(|(x, y)| (c + x * k - y * s, c + x * s + y * k))
            .to_vec()
    };
    let mut kept = Vec::new();
    for c in [137.0, 400.0, 900.0] {
        for (name, outline) in [
            ("36-gon, radius 0.5", ring(c, 0.5, 36)),
            ("36-gon, radius 0.05", ring(c, 0.05, 36)),
            ("6 x 0.3 rectangle", turned(c)),
        ] {
            for fan in [false, true] {
                let (left, seam) = seam_left(&outline, &one_step_apart(&outline), 0.05, fan);
                if left != 0 {
                    kept.push(format!("{name} at {c}, centre fan {fan}: {left} of {seam}"));
                }
            }
        }
    }
    assert!(kept.is_empty(), "seam triangles left: {kept:#?}");
}

/// Two unit squares glued at z = 0, the upper one 0.8 or 1.5 mm aside: more
/// than rounding moves an outline at any of these distances, so both caps stay.
/// This bounds how far outside a cap a sample may lie and still count as
/// covered. A slack of eight f32 steps took 0.8 mm for rounding from 400 m out.
#[test]
fn remove_internal_membrane_keeps_a_seam_shifted_by_more_than_rounding() {
    for c in [0.0, 137.0, 400.0, 900.0] {
        for shift in [0.0008, 0.0015] {
            let square = |shift: f64| SQUARE.map(|(x, y)| (c + x + shift, c + y));
            let (left, seam) = seam_left(&square(0.0), &square(shift), 1.0, false);
            assert_eq!((left, seam), (4, 4), "{shift} aside at {c}");
        }
    }
}

/// Two glued 320-gons one f32 step apart: every outline edge differs, so every
/// one is probed. That is within the pair budget and the whole seam goes. Each
/// probe used to be charged three times, which ran out of budget partway and
/// left some or all of the seam.
#[test]
fn remove_internal_membrane_probes_the_whole_outline_of_a_fine_polygon() {
    for c in [137.0, 400.0, 900.0] {
        for (fan, triangles) in [(false, 636), (true, 638)] {
            let outline = ring(c, 0.5, 320);
            let (left, seam) = seam_left(&outline, &one_step_apart(&outline), 0.05, fan);
            assert_eq!((left, seam), (0, triangles), "at {c}, centre fan {fan}");
        }
    }
}

/// Seams of outlines one f32 step apart that are too fine for the pair budget:
/// it runs out before the sampling (1100-gons) or partway through the outline
/// probes (520-gons). Nothing further is decided then, so the triangles decided
/// so far stay too: no seam is left in part.
#[test]
fn remove_internal_membrane_keeps_a_seam_whole_when_its_budget_runs_out() {
    for (n, c) in [(1100, 1.0), (520, 137.0)] {
        let outline = ring(c, 0.5, n);
        let (left, seam) = seam_left(&outline, &one_step_apart(&outline), 0.05, false);
        assert_eq!((left, seam), (2 * (n - 2), 2 * (n - 2)), "{n}-gons at {c}");
    }
}

/// Four 600-gon prisms stacked, each seam a centre fan against a corner fan:
/// each seam is under the pair budget alone, but together they pass it. The
/// budget is per mesh, so sampling stops and the seams stay as closed double
/// layers rather than costing each seam's full pair count.
#[test]
fn remove_internal_membrane_bounds_sampling_per_mesh() {
    let ring: Vec<(f64, f64)> = (0..600)
        .map(|i| {
            let a = std::f64::consts::TAU * i as f64 / 600.0;
            (0.4 * a.cos(), 0.4 * a.sin())
        })
        .collect();
    let mut cutter = Mesh::new();
    for i in 0..4 {
        cutter.merge(&prism(&ring, i as f64 * 0.3, (i + 1) as f64 * 0.3, [false, true]));
    }
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(out.indices, cutter.indices, "no seam is sampled past the per-mesh budget");
}

/// A NaN triangle passed both cap guards (`NaN < 1e-12` and
/// `NaN.abs() <= 0.9` are false) and its plane offset rounded into interior
/// bucket 0. There it stood in for the missing partner of a lone cap at
/// z = 0, whose own footprint then became the "membrane": the cap was
/// deleted and the cutter opened.
#[test]
fn remove_internal_membrane_ignores_a_nan_triangle() {
    let mut cutter = prism(&SQUARE, -1.0, 0.0, [false, false]);
    let far = [(2.0, 0.0), (3.0, 0.0), (3.0, 1.0), (2.0, 1.0)];
    cutter.merge(&prism(&far, -1.0, 1.0, [false, false]));
    let n = Vector3::new(0.0, 0.0, 1.0);
    let base = cutter.vertex_count() as u32;
    cutter.add_vertex(Point3::new(f64::NAN, 0.0, 0.0), n);
    cutter.add_vertex(Point3::new(0.5, 0.5, 0.0), n);
    cutter.add_vertex(Point3::new(0.5, 0.6, 0.0), n);
    cutter.add_triangle(base, base + 1, base + 2);
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(out.indices, cutter.indices, "a lone cap is not a membrane");
}

/// An index past the positions panicked the position read (and on wasm32
/// could wrap onto an unrelated vertex). Such a cutter is left as it is.
#[test]
fn remove_internal_membrane_leaves_an_out_of_range_index_alone() {
    let mut cutter = prism(&SQUARE, -1.0, 0.0, [false, false]);
    cutter.merge(&prism(&SQUARE, 0.0, 1.0, [false, false]));
    cutter.indices[0] = 999;
    let out = GeometryRouter::remove_internal_membrane(&cutter, Vector3::new(0.0, 0.0, 1.0));
    assert_eq!(out.indices, cutter.indices);
}

/// Non-finite file coords (e.g. `1.E999` → +inf) make the bbox-fallback's
/// axis extents `inf - inf = NaN`; the old `partial_cmp().unwrap()` panicked
/// on that NaN. A zero `axis_dir` forces that fallback branch.
#[test]
fn remove_internal_membrane_no_panic_on_non_finite_coords() {
    let mut m = Mesh::new();
    // 4 triangles (the minimum the membrane pass processes), all x = +inf so
    // the fallback's ext[0] = inf - inf = NaN reaches the axis-length sort.
    for t in 0..4u32 {
        let base = t * 3;
        for k in 0..3u32 {
            m.positions
                .extend_from_slice(&[f32::INFINITY, t as f32 + k as f32, k as f32]);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }

    // Zero axis_dir → bbox fallback that sorts the NaN-bearing extents.
    let out =
        GeometryRouter::remove_internal_membrane(&m, Vector3::new(0.0, 0.0, 0.0));
    // Reaching here at all means no panic; sanity-check a well-formed result.
    assert_eq!(out.indices.len() % 3, 0);
}

/// ALL-NaN extents (every coordinate +inf, so ext = [NaN, NaN, NaN]) must
/// not panic either, and the result must be deterministic run-to-run —
/// `total_cmp` is a total order, so `max_by` resolves ties identically
/// every time (no HashMap/pointer nondeterminism can leak into the pick).
#[test]
fn remove_internal_membrane_deterministic_on_all_nan_extents() {
    let build = || {
        let mut m = Mesh::new();
        for t in 0..4u32 {
            let base = t * 3;
            for _ in 0..3u32 {
                m.positions.extend_from_slice(&[
                    f32::INFINITY,
                    f32::INFINITY,
                    f32::INFINITY,
                ]);
                m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
            }
            m.indices.extend_from_slice(&[base, base + 1, base + 2]);
        }
        m
    };
    let a = GeometryRouter::remove_internal_membrane(&build(), Vector3::new(0.0, 0.0, 0.0));
    let b = GeometryRouter::remove_internal_membrane(&build(), Vector3::new(0.0, 0.0, 0.0));
    assert_eq!(a.indices, b.indices, "all-NaN extents must pick a deterministic axis");
    assert_eq!(a.positions.len(), b.positions.len());
    assert_eq!(a.indices.len() % 3, 0);
}

/// Pin the semantics the fix relies on: `total_cmp` orders -0.0 < 0.0 and
/// finite < NaN, and `max_by` keeps the LAST maximum on ties — so the axis
/// pick over any extent triple (including NaN and signed zeros) is total,
/// panic-free, and deterministic. This is the reference ordering for the
/// bounding-box fallback exercised by the joined-box test below.
#[test]
fn axis_pick_total_order_semantics() {
    let pick = |ext: [f64; 3]| -> usize {
        (0..3).max_by(|&i, &j| ext[i].total_cmp(&ext[j])).unwrap()
    };
    assert_eq!(pick([-0.0, 0.0, -1.0]), 1, "+0.0 outranks -0.0 in the total order");
    assert_eq!(pick([0.0, 0.0, 0.0]), 2, "ties resolve to the last index");
    assert_eq!(pick([f64::NAN, f64::NAN, f64::NAN]), 2, "all-NaN ties resolve to the last index");
    assert_eq!(pick([f64::NAN, 1.0, 2.0]), 0, "positive NaN outranks finite values");
    assert_eq!(pick([1.0, f64::INFINITY, f64::NAN]), 2, "positive NaN outranks +inf");
}

/// Reverse every facet's winding. IFC bodies are not reliably outward-wound.
fn flip_winding(m: &Mesh) -> Mesh {
    let mut o = m.clone();
    for t in o.indices.chunks_exact_mut(3) {
        t.swap(1, 2);
    }
    o
}

/// Cap classification must not depend on host winding. IFC winding is not
/// reliably outward (`kernel/mesh_bridge.rs`), and the host is not oriented
/// until AFTER the cut (`processing/src/element.rs` runs
/// `orient_mesh_outward_verdict` on the result), so an inward-wound body
/// reaches this code exactly as authored.
///
/// `exit_cap::detect` qualifies a cap on parallelism plus coincidence and then
/// vetoes with RAY PARITY (`point_inside_mesh_agreed`), which counts crossings
/// and never reads a facet's orientation. This test pins that: flipping every
/// facet must change neither the #1007 exit clearance nor the #3219 jamb
/// verdict.
///
/// An earlier revision decided the cap from a SIGNED facet normal, taking the
/// host's global convention from its signed volume. Both failure modes were
/// reproduced against it: an inward-wound slab lost the #1007 clearance push
/// entirely (0.0000 of a 0.2500 span), and an inward-wound pre-cut wall got the
/// #3219 pier-eating back (the cutter grew to 1.400 .. 4.600 against an
/// authored 2.000 .. 4.000). It could not read a MIXED-winding body at all.
/// Parity has none of those failure modes, so that design was deleted rather
/// than patched.
#[test]
fn an_inward_wound_host_is_read_the_same_as_an_outward_one() {
    let up = Vector3::new(0.0, 0.0, 1.0);
    let slab = GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(2.0, 1.0, 0.4));
    let pocket =
        GeometryRouter::make_box_mesh(Point3::new(0.5, 0.25, 0.15), Point3::new(1.5, 0.75, 0.4));
    let clearance = |host: &Mesh| {
        GeometryRouter::extend_opening_mesh_through_host(&pocket, host, up)
            .bounds()
            .1
            .z as f64
            - 0.4
    };
    let (outward, inward) = (clearance(&slab), clearance(&flip_winding(&slab)));
    assert!(
        (outward - inward).abs() < 1.0e-9 && inward > 0.0,
        "an inward-wound host must get the same exit clearance as an outward one; \
         outward {outward:.6}, inward {inward:.6}"
    );

    let cutter =
        GeometryRouter::make_box_mesh(Point3::new(2.0, -10.0, 0.5), Point3::new(4.0, 10.4, 2.5));
    let ext = GeometryRouter::extend_opening_mesh_through_host(
        &cutter,
        &flip_winding(&pre_cut_wall()),
        Vector3::new(1.0, 0.0, 0.0),
    );
    let (mn, mx) = ext.bounds();
    // NOT equality. A jamb cap is now pulled one coincidence band INTO the void
    // the host already carries, rather than left exactly on the jamb plane,
    // because a coplanar cap grazes and tears (#295370 went 622 -> 1198 open
    // edges when the push was merely declined). The property that matters is
    // one-sided: the cutter must never exceed the authored opening, which is
    // what eats the pier. Under-reaching it by a band costs nothing, because
    // the host already carries the hole and the cutter is redundant there.
    let band = 2.0f64 * 1.0e-3; // cap_band for this 2 m span
    assert!(
        (mn.x as f64) >= 2.0 - 1.0e-6 && (mx.x as f64) <= 4.0 + 1.0e-6,
        "an inward-wound pre-cut host must not have its jambs pushed into the piers; \
         cutter spans {:.3} .. {:.3}, authored 2.000 .. 4.000",
        mn.x,
        mx.x
    );
    assert!(
        (mn.x as f64) <= 2.0 + band + 1.0e-6 && (mx.x as f64) >= 4.0 - band - 1.0e-6,
        "and it must not under-reach by more than the one band it is pulled in by; \
         cutter spans {:.3} .. {:.3}",
        mn.x,
        mx.x
    );
}

// --- issue #4119: opening classification gates on TRIANGLE count, not the
// raw position-buffer length -----------------------------------------------
//
// `program::openings::classify`'s high-complexity gate (this file, above) has TWO
// exits that both label an opening `NonRectangular`, but they hand back
// DIFFERENT mesh data:
//
//   - the `triangle_count > 100 && !separable_bodies` branch hands back
//     `opening_mesh`, sourced from `self.process_element` — which runs
//     through `apply_placement` and so arrives WELDED (#4103).
//   - the per-item else-branch (reached when that gate is false but the
//     item isn't a clean box) hands back `item_mesh`, sourced from
//     `get_opening_item_meshes_world` (`probe.rs`) — which bakes with
//     `transform_mesh_world_framed` directly and is NEVER welded (#4122).
//
// So a mesh whose WELDED vertex count already dips at/under 100 while its
// (weld-invariant) triangle count stays over 100 is exactly the fixture that
// tells the two gates apart: reverting the fix (back to `vertex_count > 100`)
// silently swaps which of those two meshes — and hence which vertex count —
// the returned `CutterKind::NonRectangular` carries, even though the
// diagnostic `kind` label is `NonRectangular` either way.
mod issue_4119_triangle_count_gate {
    use super::*;
    use ifc_lite_core::{build_entity_index, EntityScanner};
    use std::fmt::Write as _;

    /// An 8×8 grid of unit quads (64 cells, 2 triangles each = 128
    /// triangles), each cell carrying its OWN four `IfcCartesianPoint`s (no
    /// sharing across cells) — the faceted-brep duplication pattern also
    /// exercised by `mesh_weld_tests.rs`'s `faceted_plate_welds_to_grid`.
    /// Raw vertex count is 4×64 = 256; the welded (G+1)×(G+1) = 81 unique
    /// grid points fall under the classifier's 100 threshold while the
    /// triangle count (128) stays over it on both sides of the weld.
    fn build_unshared_grid_faceted_brep(start_id: u32, g: usize) -> (String, u32, u32) {
        let mut out = String::new();
        let mut next_id = start_id;
        let mut face_ids: Vec<u32> = Vec::with_capacity(g * g);

        for i in 0..g {
            for j in 0..g {
                let (x, y) = (i as f64, j as f64);
                let mut corner_ids = [0u32; 4];
                for (k, (dx, dy)) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
                    .into_iter()
                    .enumerate()
                {
                    let pid = next_id;
                    let _ = writeln!(
                        out,
                        "#{pid}=IFCCARTESIANPOINT(({:.4},{:.4},0.0));",
                        x + dx,
                        y + dy
                    );
                    next_id += 1;
                    corner_ids[k] = pid;
                }
                let loop_id = next_id;
                let _ = writeln!(
                    out,
                    "#{loop_id}=IFCPOLYLOOP((#{},#{},#{},#{}));",
                    corner_ids[0], corner_ids[1], corner_ids[2], corner_ids[3]
                );
                next_id += 1;
                let bound_id = next_id;
                let _ = writeln!(out, "#{bound_id}=IFCFACEOUTERBOUND(#{loop_id},.T.);");
                next_id += 1;
                let face_id = next_id;
                let _ = writeln!(out, "#{face_id}=IFCFACE((#{bound_id}));");
                next_id += 1;
                face_ids.push(face_id);
            }
        }

        let shell_id = next_id;
        next_id += 1;
        let refs: Vec<String> = face_ids.iter().map(|id| format!("#{id}")).collect();
        let _ = writeln!(out, "#{shell_id}=IFCCLOSEDSHELL(({}));", refs.join(","));

        let brep_id = next_id;
        next_id += 1;
        let _ = writeln!(out, "#{brep_id}=IFCFACETEDBREP(#{shell_id});");

        (out, next_id, brep_id)
    }

    /// Header shared by every fixture in this module: a 40m×40m×2m
    /// `IfcPlate` (#100) with an `IfcOpeningElement` local placement (#60)
    /// ready to receive an opening Body appended after it. Entity ids stop
    /// at #64 so a generator seeded at #1000+ can never collide.
    const PLATE_HEADER: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('test.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1234567890123456789012',#2,'Test',$,$,$,$,(#10),#7);
#2=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#3=IFCPERSONANDORGANIZATION(#5,#6,$);
#4=IFCAPPLICATION(#6,'1.0','Test','Test');
#5=IFCPERSON($,'Test',$,$,$,$,$,$);
#6=IFCORGANIZATION($,'Test',$,$,$);
#7=IFCUNITASSIGNMENT((#8,#9));
#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#20=IFCLOCALPLACEMENT($,#21);
#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#23=IFCDIRECTION((0.,0.,1.));
#24=IFCDIRECTION((1.,0.,0.));
#30=IFCRECTANGLEPROFILEDEF(.AREA.,'Plate',#31,40.0,40.0);
#31=IFCAXIS2PLACEMENT2D(#32,#33);
#32=IFCCARTESIANPOINT((0.,0.));
#33=IFCDIRECTION((1.,0.));
#40=IFCEXTRUDEDAREASOLID(#30,#41,#42,2.0);
#41=IFCAXIS2PLACEMENT3D(#43,$,$);
#42=IFCDIRECTION((0.,0.,1.));
#43=IFCCARTESIANPOINT((0.,0.,0.));
#50=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#40));
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));
#100=IFCPLATE('0001234567890123456789',#2,'TestPlate',$,$,#20,#51,'Tag',$);
#60=IFCLOCALPLACEMENT(#20,#61);
#61=IFCAXIS2PLACEMENT3D(#62,#63,#64);
#62=IFCCARTESIANPOINT((0.,0.,-1.));
#63=IFCDIRECTION((0.,0.,1.));
#64=IFCDIRECTION((1.,0.,0.));
"#;

    /// A 40m×40m×2m plate hosting one opening whose Body is the
    /// unshared-grid `IfcFacetedBrep` above.
    fn plate_with_faceted_opening_ifc() -> String {
        // Start well past every hand-assigned id in `PLATE_HEADER` (highest
        // is #100) so the generator's auto-incrementing ids can never
        // collide.
        let (brep_entities, next_id, brep_id) = build_unshared_grid_faceted_brep(1000, 8);

        let mut out = String::new();
        out.push_str(PLATE_HEADER);
        out.push_str(&brep_entities);

        let rep_id = next_id;
        let pds_id = next_id + 1;
        let opening_id = next_id + 2;
        let rel_id = next_id + 3;

        let _ = writeln!(
            out,
            "#{rep_id}=IFCSHAPEREPRESENTATION(#13,'Body','Brep',(#{brep_id}));"
        );
        let _ = writeln!(out, "#{pds_id}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{rep_id}));");
        let _ = writeln!(
            out,
            "#{opening_id}=IFCOPENINGELEMENT('0001234567890123456790',#2,'Hole',$,$,#60,#{pds_id},$,.OPENING.);"
        );
        let _ = writeln!(
            out,
            "#{rel_id}=IFCRELVOIDSELEMENT('0001234567890123456791',#2,$,$,#100,#{opening_id});"
        );
        out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
        out
    }

    /// Build an `IfcFacetedBrep` of an EXACT `n`-triangle zigzag strip, each
    /// triangle authored with its OWN 3 points (the same unshared-duplication
    /// pattern as `build_unshared_grid_faceted_brep`, but per-triangle
    /// instead of per-quad so `n` can be any count — odd or even — not just a
    /// multiple of 2). Strip vertex `j` (`j` in `0..=n+1`) sits at
    /// `(j/2, j%2, 0)`; triangle `i` uses strip vertices `i, i+1, i+2`, so
    /// consecutive triangles share an edge's coordinates without sharing any
    /// `IfcCartesianPoint` entity.
    ///
    /// Returns `(entities, next_id, brep_id, welded_vertex_count,
    /// raw_vertex_count)`: welding-by-position collapses the `n+2` distinct
    /// strip coordinates, while the unwelded per-item mesh keeps all `3*n`
    /// authored points — the same 81-vs-256 signal
    /// `nonrectangular_opening_keeps_the_welded_mesh_not_the_raw_one` uses to
    /// tell the two classification paths apart.
    fn build_zigzag_triangle_strip_brep(start_id: u32, n: usize) -> (String, u32, u32, usize, usize) {
        let mut out = String::new();
        let mut next_id = start_id;
        let mut face_ids: Vec<u32> = Vec::with_capacity(n);

        let strip_point = |j: usize| -> (f64, f64) { ((j / 2) as f64, (j % 2) as f64) };

        for i in 0..n {
            // A naive strip (i, i+1, i+2) for every triangle alternates
            // winding order every other triangle — each shares an edge with
            // its neighbour, but consecutive triangles' vertex order
            // traverses that edge in the SAME rather than opposite
            // direction, flipping the face normal. Welding is by position
            // AND normal, so an unswapped strip welds into two disjoint
            // vertex groups (`2*(n+1)`) instead of one (`n+2`). Swapping the
            // first two corners on odd `i` keeps every triangle's winding —
            // and therefore its normal — consistent across the whole strip.
            let order: [usize; 3] = if i % 2 == 0 {
                [i, i + 1, i + 2]
            } else {
                [i + 1, i, i + 2]
            };
            let mut corner_ids = [0u32; 3];
            for (k, j) in order.into_iter().enumerate() {
                let (x, y) = strip_point(j);
                let pid = next_id;
                let _ = writeln!(out, "#{pid}=IFCCARTESIANPOINT(({:.4},{:.4},0.0));", x, y);
                next_id += 1;
                corner_ids[k] = pid;
            }
            let loop_id = next_id;
            let _ = writeln!(
                out,
                "#{loop_id}=IFCPOLYLOOP((#{},#{},#{}));",
                corner_ids[0], corner_ids[1], corner_ids[2]
            );
            next_id += 1;
            let bound_id = next_id;
            let _ = writeln!(out, "#{bound_id}=IFCFACEOUTERBOUND(#{loop_id},.T.);");
            next_id += 1;
            let face_id = next_id;
            let _ = writeln!(out, "#{face_id}=IFCFACE((#{bound_id}));");
            next_id += 1;
            face_ids.push(face_id);
        }

        let shell_id = next_id;
        next_id += 1;
        let refs: Vec<String> = face_ids.iter().map(|id| format!("#{id}")).collect();
        let _ = writeln!(out, "#{shell_id}=IFCCLOSEDSHELL(({}));", refs.join(","));

        let brep_id = next_id;
        next_id += 1;
        let _ = writeln!(out, "#{brep_id}=IFCFACETEDBREP(#{shell_id});");

        let welded_vertex_count = n + 2;
        let raw_vertex_count = 3 * n;
        (out, next_id, brep_id, welded_vertex_count, raw_vertex_count)
    }

    /// A plate hosting one opening whose Body is the `n`-triangle zigzag
    /// strip above. Returns `(content, welded_vertex_count,
    /// raw_vertex_count)`.
    fn plate_with_n_triangle_opening_ifc(n: usize) -> (String, usize, usize) {
        let (brep_entities, next_id, brep_id, welded_vertex_count, raw_vertex_count) =
            build_zigzag_triangle_strip_brep(1000, n);

        let mut out = String::new();
        out.push_str(PLATE_HEADER);
        out.push_str(&brep_entities);

        let rep_id = next_id;
        let pds_id = next_id + 1;
        let opening_id = next_id + 2;
        let rel_id = next_id + 3;

        let _ = writeln!(
            out,
            "#{rep_id}=IFCSHAPEREPRESENTATION(#13,'Body','Brep',(#{brep_id}));"
        );
        let _ = writeln!(out, "#{pds_id}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{rep_id}));");
        let _ = writeln!(
            out,
            "#{opening_id}=IFCOPENINGELEMENT('0001234567890123456790',#2,'Hole',$,$,#60,#{pds_id},$,.OPENING.);"
        );
        let _ = writeln!(
            out,
            "#{rel_id}=IFCRELVOIDSELEMENT('0001234567890123456791',#2,$,$,#100,#{opening_id});"
        );
        out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
        (out, welded_vertex_count, raw_vertex_count)
    }

    /// Pins the `triangle_count > 100` gate at the exact boundary. The unit
    /// suite and the corpus census both stay green under a `>` → `>=`
    /// mutation because no opening in the local corpus has
    /// `triangle_count == 100` exactly — this test supplies that case
    /// directly, plus the neighbours on either side, so a `>=` mutation is
    /// caught here even though nothing else catches it.
    ///
    /// For each `n`, builds an opening whose mesh has EXACTLY `n` triangles
    /// and checks which branch of `program::openings::classify` ran, using the
    /// same welded-vs-raw vertex-count signal as
    /// `nonrectangular_opening_keeps_the_welded_mesh_not_the_raw_one`:
    /// `n > 100` must take the `if triangle_count > 100` branch (the WELDED
    /// `opening_mesh`), `n <= 100` must take the `else` per-item branch (the
    /// UNWELDED `item_mesh`).
    #[test]
    fn triangle_count_gate_boundary() {
        for &(n, takes_high_branch) in &[(99usize, false), (100usize, false), (101usize, true)] {
            let (content, welded_vertex_count, raw_vertex_count) =
                plate_with_n_triangle_opening_ifc(n);
            let entity_index = build_entity_index(&content);
            let mut decoder = EntityDecoder::with_index(&content, entity_index);
            let router = GeometryRouter::with_units(&content, &mut decoder);
            let opening_id = find_opening_id(&content, 100);

            let plate = decoder.decode_by_id(100).expect("decode plate #100");
            let openings = crate::program::openings::classify(&plate, &[opening_id], true, &router, &mut decoder).unwrap();
            assert_eq!(openings.len(), 1, "n={n}: exactly one opening classified");

            let mesh = match &openings[0] {
                CutterKind::NonRectangular(mesh, ..) => mesh,
                other => panic!(
                    "n={n}: expected NonRectangular (a zigzag strip is never a \
                     clean box), got a different CutterKind variant: {}",
                    match other {
                        CutterKind::Rectangular(..) => "Rectangular",
                        CutterKind::DiagonalRectangular(..) => "DiagonalRectangular",
                        CutterKind::NonRectangular(..) => unreachable!(),
                    }
                ),
            };

            let triangle_count = mesh.indices.len() / 3;
            assert_eq!(
                triangle_count, n,
                "n={n}: the embedded mesh's own triangle count should be unaffected \
                 by which branch was taken"
            );

            let vertex_count = mesh.positions.len() / 3;
            if takes_high_branch {
                assert_eq!(
                    vertex_count, welded_vertex_count,
                    "n={n}: triangle_count > 100 must take the `if` branch, whose \
                     mesh is the WELDED opening_mesh ({welded_vertex_count} \
                     vertices) — reading {vertex_count} instead means the gate \
                     let this n through to the per-item branch"
                );
            } else {
                assert_eq!(
                    vertex_count, raw_vertex_count,
                    "n={n}: triangle_count <= 100 must take the `else` per-item \
                     branch, whose mesh is UNWELDED ({raw_vertex_count} vertices) \
                     — reading {vertex_count} instead means the gate incorrectly \
                     routed this n through the high-triangle-count branch"
                );
            }
        }
    }

    fn find_opening_id(content: &str, host_id: u32) -> u32 {
        let mut scanner = EntityScanner::new(content);
        let mut decoder = EntityDecoder::new(content);
        while let Some((id, type_name, start, end)) = scanner.next_entity() {
            if type_name != "IFCRELVOIDSELEMENT" {
                continue;
            }
            if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
                if entity.get_ref(4) == Some(host_id) {
                    if let Some(opening_id) = entity.get_ref(5) {
                        return opening_id;
                    }
                }
            }
        }
        panic!("no IFCRELVOIDSELEMENT found for host #{host_id}");
    }

    #[test]
    fn nonrectangular_opening_keeps_the_welded_mesh_not_the_raw_one() {
        let content = plate_with_faceted_opening_ifc();
        let entity_index = build_entity_index(&content);
        let mut decoder = EntityDecoder::with_index(&content, entity_index);
        let router = GeometryRouter::with_units(&content, &mut decoder);
        let opening_id = find_opening_id(&content, 100);

        let plate = decoder.decode_by_id(100).expect("decode plate #100");
        let openings = crate::program::openings::classify(&plate, &[opening_id], true, &router, &mut decoder).unwrap();
        assert_eq!(openings.len(), 1, "exactly one opening classified");

        let mesh = match &openings[0] {
            CutterKind::NonRectangular(mesh, ..) => mesh,
            other => panic!(
                "expected NonRectangular (128 triangles, no inferable box/frame), \
                 got a different CutterKind variant: {}",
                match other {
                    CutterKind::Rectangular(..) => "Rectangular",
                    CutterKind::DiagonalRectangular(..) => "DiagonalRectangular",
                    CutterKind::NonRectangular(..) => unreachable!(),
                }
            ),
        };

        let triangle_count = mesh.indices.len() / 3;
        let vertex_count = mesh.positions.len() / 3;
        assert_eq!(triangle_count, 128, "8x8 grid = 64 cells x 2 triangles");

        // The load-bearing assertion: with the FIXED gate (`triangle_count >
        // 100`), the opening takes the `opening_mesh` exit — welded, 81
        // vertices (9x9 grid points) — not the per-item `item_mesh` exit,
        // which is never welded and would carry all 256 raw vertices.
        // Reverting `synthesis.rs`'s gate to `vertex_count > 100` makes the
        // (already-welded) `opening_mesh`'s vertex count read <= 100, so the
        // gate is skipped and this opening falls through to the unwelded
        // per-item branch instead — this assertion goes from 81 to 256 and
        // fails.
        assert_eq!(
            vertex_count, 81,
            "expected the WELDED opening_mesh (9x9 = 81 grid points) — a \
             vertex_count of {vertex_count} means the classifier took the \
             unwelded per-item branch instead, i.e. the >100 gate is not \
             reading triangle count"
        );
    }
}

/// #4611 unified this site's far-field cutoff with
/// `ifc_lite_core::limits::coord_is_large` after finding a `>=`-vs-`>`
/// mismatch (a host vertex at exactly 10 000 m was far-field here and small
/// everywhere else). #4934 then lowered that SHARED constant from 10 km to
/// 1 km for an unrelated reason (closing the RTC re-basing gap on 1-10 km
/// survey-grid sites) and deliberately did NOT move this cutoff with it: see
/// `EXIT_CAP_FAR_FIELD_THRESHOLD_METERS`'s doc in `exit_cap.rs` for why the
/// two must diverge. This module now pins exit_cap's OWN constant, not the
/// shared one, so it stops moving if the RTC gate moves again.
mod issue_4611_far_field_threshold {
    use super::*;
    use exit_cap::EXIT_CAP_FAR_FIELD_THRESHOLD_METERS as THRESHOLD;

    fn host_with_vertex(p: [f64; 3]) -> Mesh {
        let mut m = Mesh::new();
        m.add_vertex(Point3::new(p[0], p[1], p[2]), Vector3::new(0.0, 0.0, 1.0));
        m.add_vertex(Point3::new(0.0, 0.0, 0.0), Vector3::new(0.0, 0.0, 1.0));
        m.add_vertex(Point3::new(1.0, 0.0, 0.0), Vector3::new(0.0, 0.0, 1.0));
        m.add_triangle(0, 1, 2);
        m
    }

    #[test]
    fn a_vertex_exactly_at_the_threshold_is_not_far_field() {
        assert!(
            !exit_cap::any_vertex_is_large(&host_with_vertex([THRESHOLD, 0.0, 0.0])),
            "a host vertex at exactly {THRESHOLD} m must not be far-field (strict >)"
        );
    }

    #[test]
    fn a_vertex_past_the_threshold_is_far_field_on_any_axis_and_either_sign() {
        let past = THRESHOLD + 0.5;
        for v in [[past, 0.0, 0.0], [0.0, -past, 0.0], [0.0, 0.0, past]] {
            assert!(
                exit_cap::any_vertex_is_large(&host_with_vertex(v)),
                "{v:?} must suppress the veto"
            );
        }
    }

    #[test]
    fn a_host_entirely_inside_the_threshold_is_not_far_field() {
        let inside = THRESHOLD * 0.5;
        assert!(!exit_cap::any_vertex_is_large(&host_with_vertex([
            inside, -inside, inside
        ])));
    }

    /// #4934 regression guard: a host at 5 km sits PAST the new RTC gate
    /// (1 km) but under exit_cap's own retained 10 km cutoff, so this must
    /// classify identically before and after #4934 lowered the RTC gate — a
    /// 5 km host is a stand-in for the un-rebased multi-building/corridor
    /// case the review flagged (median translation near the origin, a valid
    /// host 1-10 km away).
    #[test]
    fn a_5km_host_is_unchanged_by_the_lowered_rtc_gate() {
        assert!(
            !exit_cap::any_vertex_is_large(&host_with_vertex([5_000.0, 0.0, 0.0])),
            "5 km must stay under exit_cap's own 10 km cutoff regardless of the RTC gate's value"
        );
    }
}


#[test]
fn issue_6940_rectangular_merge_preserves_small_gaps_and_steps() {
    let rect = |lo: [f64; 3], hi: [f64; 3]| CutterKind::Rectangular(
        Point3::from(lo), Point3::from(hi), Some(Vector3::z()));
    let covered = |openings: &[CutterKind], p: [f64; 3]| openings.iter().any(|o| {
        let CutterKind::Rectangular(lo, hi, _) = o else { panic!("rectangular fixture") };
        (0..3).all(|k| p[k] >= lo[k] && p[k] <= hi[k])
    });
    for (original, witness) in [
        (vec![rect([0.,0.,0.], [1.,1.,1.]), rect([1.001,0.,0.], [2.,1.,1.])], [1.0005,0.5,0.5]),
        (vec![rect([0.,0.,0.], [1.,1.,1.]), rect([0.5,0.005,0.], [2.,1.005,1.])], [1.5,0.002,0.5]),
    ] {
        assert!(!covered(&original, witness), "witness is authored solid, not an opening");
        let merged = GeometryRouter::merge_rectangular_openings(&original);
        assert!(!covered(&merged, witness), "near adjacency must not manufacture a cut");
        for p in [[0.25,0.5,0.5], [1.5,0.5,0.5]] {
            assert!(covered(&original, p) && covered(&merged, p), "both real cutters survive");
        }
    }
    let tiled = vec![rect([0.,0.,0.], [1.,1.,1.]), rect([1.,0.,0.], [2.,1.,1.])];
    let merged = GeometryRouter::merge_rectangular_openings(&tiled);
    assert_eq!(merged.len(), 1, "an exact rectangular union still coalesces");
    for p in [[0.5,0.5,0.5], [1.,0.5,0.5], [1.5,0.5,0.5]] {
        assert!(covered(&merged, p));
    }
}

#[path = "opening_merge_fixture_tests.rs"]
mod opening_merge_fixture_tests;


/// #13373. The depth axis has mixed signs. Projecting only the two
/// diagonal corners misses both extrema, and the off-centre opening
/// needs different distances to reach the wall's opposite faces.
#[test]
fn oblique_opening_reaches_both_projected_faces_in_either_direction_13373() {
    let router = GeometryRouter::new();
    let dir = Vector3::new(0.6, -0.8, 0.);
    for direction in [dir, -dir] {
        let (lo, hi) = router.extend_opening_along_direction(
            Point3::new(-0.025, -0.125, -1.25),
            Point3::new(0.225, 0.125, 1.25),
            Point3::new(-1., -0.5, -1.5),
            Point3::new(1., 0.5, 1.5),
            direction,
        );
        // Along +dir from the origin, the wall spans [-1, 1] and the opening [-0.115, 0.235].
        // The two shifts include the 20 micrometre coplanarity pad.
        assert!((lo - Point3::new(-0.556012, -0.737016, -1.25)).norm() < 1e-12, "{lo:?}");
        assert!((hi - Point3::new(0.684012, 0.833016, 1.25)).norm() < 1e-12, "{hi:?}");
    }
}

#[test]
fn tied_extents_remove_only_the_two_shared_z_caps_13373() {
    // Equal X, Y and Z extents make Z the last maximum. Choosing X or Y
    // instead would miss the four internal triangles at z = 1.
    let half =
        |z| GeometryRouter::make_box_mesh(Point3::new(0., 0., z), Point3::new(2., 2., z + 1.));
    let mut joined = half(0.);
    joined.merge(&half(1.));
    let result = GeometryRouter::remove_internal_membrane(&joined, Vector3::zeros());
    let on_plane = |index: &u32| joined.positions[*index as usize * 3 + 2] == 1.;
    let exterior: Vec<_> = joined
        .indices
        .chunks_exact(3)
        .filter(|face| !face.iter().all(on_plane))
        .flatten()
        .copied()
        .collect();
    assert_eq!(exterior.len(), 20 * 3);
    assert_eq!(result.indices, exterior);
    assert_eq!(result.positions, joined.positions);
}
