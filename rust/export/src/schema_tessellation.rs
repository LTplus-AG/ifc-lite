// SPDX-License-Identifier: MPL-2.0
//! IFC4 / IFC4X3 -> IFC2X3: tessellated face sets become faceted breps or face
//! based surface models (#12565). Twin of `schema-converter-tessellation.ts`.
//!
//! IFC2X3 has no `IfcTriangulatedFaceSet`, `IfcPolygonalFaceSet`,
//! `IfcCartesianPointList3D`, `IfcIndexedPolygonalFace` or colour and texture
//! maps, and each is a non-rooted resource that cannot be proxied, so the
//! export refused the file. This pre-pass reads the source once and rewrites:
//!
//! - a face set stays at its own id (every `IfcShapeRepresentation.Items` and
//!   `IfcStyledItem.Item` naming it stays valid) as `IfcFacetedBrep(#shell)`
//!   when `Closed` is `.T.`, else `IfcFaceBasedSurfaceModel((#faces))`. An
//!   unset `Closed` is written as the surface model: a solid is a claim the
//!   source did not make, and a closed surface model is no weaker file;
//! - one `IfcCartesianPoint` per point actually used, shared by every face (and
//!   every face set over the same list) that indexes it; `CoordIndex` is
//!   1-based and, when `PnIndex` is set, indexes it first;
//! - one `IfcPolyLoop`, `IfcFaceOuterBound` and `IfcFace` per face; a polygonal
//!   face's `InnerCoordIndices` become `IfcFaceBound` loops;
//! - the point list, the polygonal face records and the colour and texture maps
//!   of a converted set are omitted, but only when no other record names them;
//! - an `IfcShapeRepresentation` of type `Tessellation` whose items are all
//!   converted sets becomes `Brep` or `SurfaceModel`; where its items mix, the
//!   closed ones are written as surface models so one type holds for all;
//! - `Normals`, colour maps and texture maps have no IFC2X3 slot: dropped and
//!   reported.
//!
//! A set whose lists cannot be read, or whose indices fall outside its list,
//! is left alone, so the export refuses it as before (the TypeScript twin
//! throws for the second). Only an unedited full export arms it, with every
//! record converted here at scan time and its ids taken from the writer's
//! allocator in file order.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::{slot_ref, slot_unset};

const TRIANGULATED: &str = "IFCTRIANGULATEDFACESET";
const POLYGONAL: &str = "IFCPOLYGONALFACESET";
const POINTS: &str = "IFCCARTESIANPOINTLIST3D";
const FACE: &str = "IFCINDEXEDPOLYGONALFACE";
const FACE_WITH_VOIDS: &str = "IFCINDEXEDPOLYGONALFACEWITHVOIDS";
const COLOUR_MAP: &str = "IFCINDEXEDCOLOURMAP";
const TEXTURE_MAP: &str = "IFCINDEXEDTRIANGLETEXTUREMAP";
const SHAPE: &str = "IFCSHAPEREPRESENTATION";
const STYLED: &str = "IFCSTYLEDITEM";
const REPRESENTATION_TYPE: usize = 2;

/// What [`Tessellation::apply`] decided for one record.
pub(crate) enum Applied {
    /// The record's final text, or empty for a record the conversion omits.
    Done(String),
    /// The record with its RepresentationType changed; it converts on from there.
    Retyped(String),
}

#[derive(Default)]
pub(crate) struct Tessellation {
    written: HashMap<u32, String>,
    omitted: HashSet<u32>,
    retyped: HashMap<u32, &'static str>,
    added: Vec<String>,
    normals: usize,
    colour_maps: usize,
    texture_maps: usize,
    brep: usize,
    surface: usize,
    unset: usize,
    demoted: usize,
    degenerate: usize,
}

struct Span {
    start: usize,
    end: usize,
}

struct Set {
    id: u32,
    triangles: bool,
    closed: bool,
    unset: bool,
    demoted: bool,
    points: u32,
    slots: Vec<String>,
}

fn text(content: &[u8], s: &Span) -> String {
    String::from_utf8_lossy(&content[s.start..s.end]).into_owned()
}

fn index_list(token: &str) -> Option<Vec<usize>> {
    list_items(token)?
        .iter()
        .map(|t| {
            let t = t.trim();
            (!t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()))
                .then(|| t.parse().ok())
                .flatten()
        })
        .collect()
}

/// The finite number a point coordinate token spells, or `None`.
fn finite(token: &str) -> bool {
    let t = token.trim();
    t.bytes()
        .next()
        .is_some_and(|b| b.is_ascii_digit() || matches!(b, b'-' | b'+' | b'.'))
        && t.parse::<f64>().is_ok_and(f64::is_finite)
}

/// Whether the slot is the string `Tessellation`, in any case.
fn is_tessellation(slot: &str) -> bool {
    let t = slot.trim();
    t.len() >= 2
        && t.starts_with('\'')
        && t.ends_with('\'')
        && t[1..t.len() - 1].eq_ignore_ascii_case("tessellation")
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// Every `#n` the record names after its own id, outside strings.
fn names(record: &str, out: &mut Vec<u32>) {
    if let Some(open) = record.find('(') {
        crate::step_text::refs_in_line(record[open..].as_bytes(), out);
    }
}

impl Tessellation {
    /// Reads an IFC4 or IFC4X3 source going to IFC2X3; anything else arms nothing.
    #[inline(never)]
    pub(crate) fn scan(
        content: &[u8],
        from: &str,
        to: &str,
        kept: &dyn Fn(u32, usize) -> bool,
        allocate: &mut dyn FnMut() -> Option<u32>,
    ) -> Self {
        if to != "IFC2X3" || !matches!(from, "IFC4" | "IFC4X3") {
            return Self::default();
        }
        if !contains(content, TRIANGULATED.as_bytes()) && !contains(content, POLYGONAL.as_bytes()) {
            return Self::default();
        }
        let mut kinds: HashMap<u32, String> = HashMap::new();
        let mut spans: HashMap<u32, Span> = HashMap::new();
        let mut order: Vec<u32> = Vec::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            if !kept(id, start) {
                continue;
            }
            let ty = ty.to_ascii_uppercase();
            if matches!(
                ty.as_str(),
                TRIANGULATED
                    | POLYGONAL
                    | POINTS
                    | FACE
                    | FACE_WITH_VOIDS
                    | COLOUR_MAP
                    | TEXTURE_MAP
                    | SHAPE
                    | STYLED
            ) {
                if ty == TRIANGULATED || ty == POLYGONAL {
                    order.push(id);
                }
                spans.insert(id, Span { start, end });
                kinds.insert(id, ty);
            }
        }
        let read = |id: u32| -> Option<(String, Vec<String>)> {
            crate::step_log::read_slots(&text(content, spans.get(&id)?))
        };
        let type_of = |id: u32| kinds.get(&id).map(String::as_str);
        let faces_of = |token: &str| -> Option<Vec<u32>> {
            let refs: Vec<u32> = list_items(token)?
                .iter()
                .map(|m| slot_ref(m))
                .collect::<Option<_>>()?;
            (!refs.is_empty()
                && refs
                    .iter()
                    .all(|r| matches!(type_of(*r), Some(FACE | FACE_WITH_VOIDS))))
            .then_some(refs)
        };
        // 1. The sets the pre-pass can read: what they name, and whether Closed is stated.
        let mut sets: Vec<Set> = Vec::new();
        for id in order {
            let Some((ty, slots)) = read(id) else {
                continue;
            };
            let triangles = ty == TRIANGULATED;
            let (points_at, closed_at, arity) = if triangles { (0, 2, 5) } else { (0, 1, 4) };
            if slots.len() != arity {
                continue;
            }
            let Some(points) = slot_ref(&slots[points_at]).filter(|p| type_of(*p) == Some(POINTS))
            else {
                continue;
            };
            let closed = slots[closed_at].trim().to_ascii_uppercase();
            if !matches!(closed.as_str(), ".T." | ".F." | "$") {
                continue;
            }
            if !triangles && faces_of(&slots[2]).is_none() {
                continue;
            }
            sets.push(Set {
                id,
                triangles,
                closed: closed == ".T.",
                unset: closed == "$",
                demoted: false,
                points,
                slots,
            });
        }
        if sets.is_empty() {
            return Self::default();
        }
        let mut out = Self::default();
        let by_id: HashMap<u32, usize> = sets.iter().enumerate().map(|(i, s)| (s.id, i)).collect();
        // 2. Representations: retype the all-converted ones, demote closed sets sharing one with open ones.
        let mut reps: Vec<(u32, Vec<usize>)> = Vec::new();
        for (&id, ty) in &kinds {
            if ty != SHAPE {
                continue;
            }
            let Some((_, slots)) = read(id) else { continue };
            if slots.len() <= 3 || !is_tessellation(&slots[REPRESENTATION_TYPE]) {
                continue;
            }
            let Some(refs) = list_items(&slots[3])
                .and_then(|m| m.iter().map(|r| slot_ref(r)).collect::<Option<Vec<u32>>>())
            else {
                continue;
            };
            let items: Vec<u32> = refs
                .into_iter()
                .filter(|r| type_of(*r) != Some(STYLED))
                .collect();
            if !items.is_empty() && items.iter().all(|i| by_id.contains_key(i)) {
                reps.push((id, items.iter().map(|i| by_id[i]).collect()));
            }
        }
        reps.sort_by_key(|(id, _)| *id);
        loop {
            let mut changed = false;
            for (_, items) in &reps {
                if items.iter().all(|&i| sets[i].closed) {
                    continue;
                }
                for &i in items {
                    if sets[i].closed {
                        sets[i].closed = false;
                        sets[i].demoted = true;
                        changed = true;
                    }
                }
            }
            if !changed {
                break;
            }
        }
        for (id, items) in &reps {
            out.retyped.insert(
                *id,
                if sets[items[0]].closed {
                    "Brep"
                } else {
                    "SurfaceModel"
                },
            );
        }
        // 3. Write every set, ids from the allocator in file order.
        let mut point_ids: HashMap<(u32, usize), u32> = HashMap::new();
        let mut point_lists: HashMap<u32, Rc<Vec<String>>> = HashMap::new();
        let mut converted: Vec<usize> = Vec::new();
        for (n, set) in sets.iter().enumerate() {
            if !point_lists.contains_key(&set.points) {
                let members =
                    read(set.points).and_then(|(_, s)| s.first().and_then(|t| list_items(t)));
                let Some(members) = members.filter(|m| {
                    !m.is_empty()
                        && m.iter().all(|m| {
                            list_items(m)
                                .is_some_and(|c| c.len() == 3 && c.iter().all(|x| finite(x)))
                        })
                }) else {
                    continue;
                };
                point_lists.insert(
                    set.points,
                    Rc::new(members.iter().map(|m| m.trim().to_string()).collect()),
                );
            }
            let points = Rc::clone(&point_lists[&set.points]);
            let pn_at = if set.triangles { 4 } else { 3 };
            let pn = if slot_unset(&set.slots[pn_at]) {
                None
            } else {
                match index_list(&set.slots[pn_at]) {
                    Some(p) => Some(p),
                    None => continue,
                }
            };
            let reach = pn.as_ref().map_or(points.len(), Vec::len);
            let mut faces: Vec<(Vec<usize>, Vec<Vec<usize>>)> = Vec::new();
            let mut bad = false;
            if set.triangles {
                match list_items(&set.slots[3]) {
                    Some(triples) if !triples.is_empty() => {
                        for t in &triples {
                            match index_list(t) {
                                Some(i) if i.len() == 3 => faces.push((i, Vec::new())),
                                _ => bad = true,
                            }
                        }
                    }
                    _ => bad = true,
                }
            } else {
                for f in faces_of(&set.slots[2]).unwrap_or_default() {
                    let Some((fty, fs)) = read(f) else {
                        bad = true;
                        continue;
                    };
                    let outer = fs.first().and_then(|t| index_list(t));
                    let voids: Option<Vec<Vec<usize>>> = if fty == FACE_WITH_VOIDS {
                        fs.get(1)
                            .and_then(|t| list_items(t))
                            .and_then(|m| m.iter().map(|v| index_list(v)).collect())
                    } else {
                        Some(Vec::new())
                    };
                    match (outer, voids) {
                        (Some(o), Some(v)) => faces.push((o, v)),
                        _ => bad = true,
                    }
                }
            }
            // The point a face's 1-based index names, through PnIndex when set.
            let resolve = |index: usize| -> Option<usize> {
                if index < 1 || index > reach {
                    return None;
                }
                let at = pn.as_ref().map_or(index, |p| p[index - 1]);
                (1..=points.len()).contains(&at).then_some(at)
            };
            if bad
                || faces.iter().any(|(o, v)| {
                    o.iter()
                        .chain(v.iter().flatten())
                        .any(|&i| resolve(i).is_none())
                })
            {
                continue;
            }
            // Allocated and written from here: a set that got this far converts.
            let mut lines: Vec<String> = Vec::new();
            let mut degenerate = 0usize;
            let mut face_ids: Vec<u32> = Vec::new();
            for (outer, voids) in &faces {
                if outer.len() < 3 {
                    degenerate += 1;
                    continue;
                }
                let mut bounds = Vec::new();
                for (k, indices) in std::iter::once(outer)
                    .chain(voids.iter().filter(|v| v.len() >= 3))
                    .enumerate()
                {
                    let mut refs = Vec::new();
                    for &i in indices {
                        let at = resolve(i).unwrap_or(1);
                        let p = match point_ids.get(&(set.points, at)) {
                            Some(&p) => p,
                            None => {
                                let Some(p) = allocate() else {
                                    return Self::default();
                                };
                                point_ids.insert((set.points, at), p);
                                lines.push(format!("#{p}=IFCCARTESIANPOINT({});", points[at - 1]));
                                p
                            }
                        };
                        refs.push(format!("#{p}"));
                    }
                    let (Some(l), Some(b)) = (allocate(), allocate()) else {
                        return Self::default();
                    };
                    lines.push(format!("#{l}=IFCPOLYLOOP(({}));", refs.join(",")));
                    lines.push(format!(
                        "#{b}={}(#{l},.T.);",
                        if k == 0 {
                            "IFCFACEOUTERBOUND"
                        } else {
                            "IFCFACEBOUND"
                        }
                    ));
                    bounds.push(format!("#{b}"));
                }
                let Some(f) = allocate() else {
                    return Self::default();
                };
                lines.push(format!("#{f}=IFCFACE(({}));", bounds.join(",")));
                face_ids.push(f);
            }
            if face_ids.is_empty() {
                continue;
            }
            let refs = face_ids
                .iter()
                .map(|f| format!("#{f}"))
                .collect::<Vec<_>>()
                .join(",");
            let Some(shell) = allocate() else {
                return Self::default();
            };
            if set.closed {
                lines.push(format!("#{shell}=IFCCLOSEDSHELL(({refs}));"));
                out.written
                    .insert(set.id, format!("#{}=IFCFACETEDBREP(#{shell});", set.id));
                out.brep += 1;
            } else {
                lines.push(format!("#{shell}=IFCCONNECTEDFACESET(({refs}));"));
                out.written.insert(
                    set.id,
                    format!("#{}=IFCFACEBASEDSURFACEMODEL((#{shell}));", set.id),
                );
                out.surface += 1;
            }
            out.added.extend(lines);
            out.degenerate += degenerate;
            out.unset += usize::from(set.unset);
            out.demoted += usize::from(set.demoted);
            out.normals += usize::from(set.triangles && !slot_unset(&set.slots[1]));
            converted.push(n);
        }
        // Representations whose items did not all convert keep their type, and their sets keep their refusal.
        let done: HashSet<u32> = converted.iter().map(|&n| sets[n].id).collect();
        out.retyped.retain(|id, _| {
            reps.iter()
                .find(|(r, _)| r == id)
                .is_some_and(|(_, items)| items.iter().all(|&i| done.contains(&sets[i].id)))
        });
        out.omit_resources(content, &kinds, &spans, &sets, &converted, kept);
        out
    }

    /// The records only converted sets name: omitted, whatever the file says about them elsewhere.
    fn omit_resources(
        &mut self,
        content: &[u8],
        kinds: &HashMap<u32, String>,
        spans: &HashMap<u32, Span>,
        sets: &[Set],
        converted: &[usize],
        kept: &dyn Fn(u32, usize) -> bool,
    ) {
        let done: HashSet<u32> = converted.iter().map(|&n| sets[n].id).collect();
        let mut naming: HashMap<u32, usize> = HashMap::new();
        for &n in converted {
            *naming.entry(sets[n].points).or_insert(0) += 1;
            if !sets[n].triangles {
                let mut refs = Vec::new();
                names(&format!("#0=X{}", sets[n].slots[2]), &mut refs);
                for f in refs {
                    *naming.entry(f).or_insert(0) += 1;
                }
            }
        }
        // Colour and texture maps that map a converted set, and the lists they name.
        let mut maps: Vec<u32> = Vec::new();
        for (&id, ty) in kinds {
            let (mapped, list) = match ty.as_str() {
                COLOUR_MAP => (0, 2),
                TEXTURE_MAP => (1, 2),
                _ => continue,
            };
            let Some((_, slots)) = crate::step_log::read_slots(&text(content, &spans[&id])) else {
                continue;
            };
            let Some(target) = slots.get(mapped).and_then(|s| slot_ref(s)) else {
                continue;
            };
            if !done.contains(&target) {
                continue;
            }
            self.omitted.insert(id);
            if ty == COLOUR_MAP {
                self.colour_maps += 1
            } else {
                self.texture_maps += 1
            }
            maps.push(id);
            if let Some(l) = slots.get(list).and_then(|s| slot_ref(s)) {
                *naming.entry(l).or_insert(0) += 1;
            }
        }
        // Reference counts over every kept record outside the converted sets, which name them by construction.
        let mut uses: HashMap<u32, usize> = HashMap::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        let mut refs = Vec::new();
        while let Some((id, _, start, end)) = scanner.next_entity() {
            if !kept(id, start) {
                continue;
            }
            refs.clear();
            names(&String::from_utf8_lossy(&content[start..end]), &mut refs);
            refs.sort_unstable();
            refs.dedup();
            for r in &refs {
                if naming.contains_key(r) {
                    *uses.entry(*r).or_insert(0) += 1;
                }
            }
        }
        for (id, n) in naming {
            if uses.get(&id) == Some(&n) {
                self.omitted.insert(id);
            }
        }
    }

    /// The conversion of source record `id` with text `line`, `None` for a record it leaves to the generic path.
    pub(crate) fn apply(&self, id: u32, line: &str) -> Option<Applied> {
        if self.omitted.contains(&id) {
            return Some(Applied::Done(String::new()));
        }
        if let Some(text) = self.written.get(&id) {
            return Some(Applied::Done(text.clone()));
        }
        let retyped = self.retyped.get(&id)?;
        crate::step_log::replace_argument(line, REPRESENTATION_TYPE, &format!("'{retyped}'"))
            .map(Applied::Retyped)
    }

    /// Records written, to append after the source records.
    pub(crate) fn added(&mut self) -> Vec<String> {
        std::mem::take(&mut self.added)
    }

    pub(crate) fn warnings(&self) -> Vec<String> {
        let mut out = Vec::new();
        if self.brep + self.surface > 0 {
            out.push(format!("{} tessellated face set(s) were written without IfcTriangulatedFaceSet or IfcPolygonalFaceSet, which IFC2X3 lacks: {} as IfcFacetedBrep, {} as IfcFaceBasedSurfaceModel (#12565).", self.brep + self.surface, self.brep, self.surface));
        }
        if self.unset > 0 {
            out.push(format!("{} face set(s) leave Closed unset and were written as IfcFaceBasedSurfaceModel, not as a solid (#12565).", self.unset));
        }
        if self.demoted > 0 {
            out.push(format!("{} closed face set(s) share a representation with an open one and were written as IfcFaceBasedSurfaceModel so one RepresentationType holds (#12565).", self.demoted));
        }
        let gone: Vec<String> = [
            (self.normals, "face set Normals"),
            (self.colour_maps, "IfcIndexedColourMap"),
            (self.texture_maps, "IfcIndexedTriangleTextureMap"),
        ]
        .iter()
        .filter(|(n, _)| *n > 0)
        .map(|(n, what)| format!("{n} {what}"))
        .collect();
        if !gone.is_empty() {
            out.push(format!("{} dropped: IFC2X3 has no equivalent for a tessellated face set's normals, colours or textures (#12565).", gone.join(", ")));
        }
        if self.degenerate > 0 {
            out.push(format!("{} face(s) with fewer than three points were left out of their face set: IfcPolyLoop needs three (#12565).", self.degenerate));
        }
        out
    }
}

#[cfg(test)]
#[path = "schema_tessellation_tests.rs"]
mod tests;
