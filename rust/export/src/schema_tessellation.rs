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
//!   source did not make, and a closed surface model is no weaker file. So is
//!   a closed set that loses a face or hole naming three or more distinct
//!   points (a dropped face takes its holes), or has kept faces that do not
//!   meet every edge once each way, as written (a hole winding with its outer
//!   loop is reversed): its shell is open or inconsistently oriented. So is a
//!   closed set whose faces fall into patches that share no point: an
//!   `IfcClosedShell` is one connected shell, so each patch is a face set of
//!   the surface model. A closed set whose parts touch at a point without
//!   sharing an edge there is refused: an `IfcClosedShell` is a 2-manifold, and
//!   no split is guessed;
//! - one `IfcCartesianPoint` per point actually used, shared by every face (and
//!   every face set over the same list) that indexes it; `CoordIndex` is
//!   1-based and, when `PnIndex` is set, indexes it first;
//! - one `IfcPolyLoop`, `IfcFaceOuterBound` and `IfcFace` per face; a polygonal
//!   face's `InnerCoordIndices` become `IfcFaceBound` loops;
//! - the point list, the polygonal face records, the colour and texture maps
//!   (and the lists and texture coordinate records only those maps name) of a
//!   converted set are omitted, but only when no other record names them;
//! - an `IfcShapeRepresentation` of type `Tessellation` or `SurfaceOrSolidModel`
//!   with converted sets becomes `Brep`, `SurfaceModel` or `SolidModel` according to
//!   its output items; incompatible mixtures are refused;
//! - `Normals`, a point list's `TagList`, colour maps and texture maps have no
//!   IFC2X3 slot: dropped and reported.
//!
//! A set whose lists cannot be read, or whose faces cannot be written (an
//! index outside its list, a point list that is not 3D), or that would be a
//! surface model while a Boolean result names it as an operand (IFC2X3's
//! `IfcBooleanOperand` has no surface model, #12742), is left alone, so the
//! export refuses it, or the point list only it consumed (the TypeScript twin
//! refuses it at the record with the reason). That is decided before representations are settled, so
//! the unreadable never shapes the readable. Only an unedited full export arms
//! it, with every record converted here at scan time and its ids taken from
//! the writer's allocator in file order.

use std::collections::{HashMap, HashSet};

use crate::schema_tessellation_omit::{omit_resources, Converted, MAPS};
use crate::schema_tessellation_read::{
    Index, Set, POLYGONAL, REPRESENTATION_TYPE, TRIANGULATED,
};

/// What [`Tessellation::apply`] decided for one record.
pub(crate) enum Applied {
    /// The record's final text, or empty for a record the conversion omits.
    Done(String),
    /// The record with its RepresentationType changed; it converts on from there.
    Retyped(String),
    /// Refused, with the source type and why.
    Refused { entity_type: &'static str, reason: &'static str },
}

/// Why a closed set whose parts touch at a point is refused.
const TOUCHING: &str = "its closed faces touch at a point without sharing an edge there, and an IfcClosedShell must be a 2-manifold";

#[derive(Default)]
pub(crate) struct Tessellation {
    written: HashMap<u32, String>,
    /// Sets refused at their own record: source type and why.
    refused: HashMap<u32, (&'static str, &'static str)>,
    omitted: HashSet<u32>,
    retyped: HashMap<u32, Option<&'static str>>,
    added: Vec<String>,
    normals: usize,
    tag_lists: usize,
    /// Dropped maps, in the order of `MAPS`.
    maps: [usize; 3],
    brep: usize,
    surface: usize,
    unset: usize,
    opened: usize,
    split: usize,
    degenerate: usize,
    holes: usize,
}

/// Whether `needle` occurs in `haystack`, in any case: STEP keywords are case-insensitive, as `Index::read` treats them.
fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|w| w.eq_ignore_ascii_case(needle))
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
        extra_list_claims: &HashMap<u32, usize>,
    ) -> Self {
        if to != "IFC2X3" || !matches!(from, "IFC4" | "IFC4X3") {
            return Self::default();
        }
        if !contains(content, TRIANGULATED.as_bytes()) && !contains(content, POLYGONAL.as_bytes()) {
            return Self::default();
        }
        let index = Index::read(content, kept);
        // 1. The sets the pre-pass can read and write, their faces planned, and those it refuses.
        let (sets, refused) = index.sets();
        if sets.is_empty() && refused.is_empty() {
            return Self::default();
        }
        let mut out = Self {
            retyped: index.representations(&sets, &refused),
            refused: refused.iter().map(|r| (r.id, (r.entity_type, TOUCHING))).collect(),
            ..Self::default()
        };
        // 3. Write every set, ids from the allocator in file order.
        if out.write_sets(&sets, allocate).is_none() {
            return Self::default();
        }
        // 4. The records only the converted sets name; a refused set stops what it names, so its own refusal is the one raised.
        let converted: Vec<Converted> = sets
            .iter()
            .map(|s| (s.id, s.points, &s.face_records))
            .chain(refused.iter().map(|r| (r.id, r.points, &r.face_records)))
            .map(|(id, points, faces)| Converted { id, points, faces })
            .collect();
        let omitted = omit_resources(content, &index.kinds, &index.spans, &converted, kept, extra_list_claims);
        out.omitted = omitted.ids;
        out.maps = omitted.maps;
        out.tag_lists = omitted.tagged;
        out
    }

    /// Allocates and writes every set; `None` when the allocator runs out, which arms nothing.
    fn write_sets(
        &mut self,
        sets: &[Set],
        allocate: &mut dyn FnMut() -> Option<u32>,
    ) -> Option<()> {
        let mut point_ids: HashMap<(u32, usize), u32> = HashMap::new();
        for set in sets {
            let mut lines: Vec<String> = Vec::new();
            let mut face_ids: Vec<u32> = Vec::new();
            for (outer, voids) in &set.plan.faces {
                let outer_area = (!voids.is_empty())
                    .then(|| crate::schema_tessellation_plan::loop_area(outer, &set.list));
                let mut bounds = Vec::new();
                for (k, indices) in std::iter::once(outer).chain(voids).enumerate() {
                    let mut refs = Vec::new();
                    for &at in indices {
                        let p = match point_ids.get(&(set.points, at)) {
                            Some(&p) => p,
                            None => {
                                let p = allocate()?;
                                point_ids.insert((set.points, at), p);
                                lines.push(format!(
                                    "#{p}=IFCCARTESIANPOINT({});",
                                    set.list[at - 1].token
                                ));
                                p
                            }
                        };
                        refs.push(format!("#{p}"));
                    }
                    let (l, b) = (allocate()?, allocate()?);
                    lines.push(format!("#{l}=IFCPOLYLOOP(({}));", refs.join(",")));
                    let bound = if k == 0 {
                        "IFCFACEOUTERBOUND"
                    } else {
                        "IFCFACEBOUND"
                    };
                    let reverse = k > 0
                        && outer_area.is_some_and(|area| {
                            crate::schema_tessellation_plan::same_winding(area, indices, &set.list)
                        });
                    let orientation = if reverse { 'F' } else { 'T' };
                    lines.push(format!("#{b}={bound}(#{l},.{orientation}.);"));
                    bounds.push(format!("#{b}"));
                }
                let f = allocate()?;
                lines.push(format!("#{f}=IFCFACE(({}));", bounds.join(",")));
                face_ids.push(f);
            }
            let record = if set.closed {
                self.brep += 1;
                let refs = face_ids
                    .iter()
                    .map(|f| format!("#{f}"))
                    .collect::<Vec<_>>()
                    .join(",");
                let shell = allocate()?;
                lines.push(format!("#{shell}=IFCCLOSEDSHELL(({refs}));"));
                format!("#{}=IFCFACETEDBREP(#{shell});", set.id)
            } else {
                self.surface += 1;
                // One connected face set per patch of faces that share a point.
                let mut shells = Vec::new();
                for patch in patches(&set.plan.faces) {
                    let refs = patch
                        .iter()
                        .map(|&i| format!("#{}", face_ids[i]))
                        .collect::<Vec<_>>()
                        .join(",");
                    let shell = allocate()?;
                    lines.push(format!("#{shell}=IFCCONNECTEDFACESET(({refs}));"));
                    shells.push(format!("#{shell}"));
                }
                format!(
                    "#{}=IFCFACEBASEDSURFACEMODEL(({}));",
                    set.id,
                    shells.join(",")
                )
            };
            self.written.insert(set.id, record);
            self.added.extend(lines);
            self.degenerate += set.plan.left;
            self.holes += set.plan.inner_left;
            self.unset += usize::from(set.unset);
            self.opened += usize::from(set.opened);
            self.split += usize::from(set.split);
            self.normals += usize::from(set.normals);
        }
        Some(())
    }

    /// The conversion of source record `id` with text `line`, `None` for a record it leaves to the generic path.
    pub(crate) fn apply(&self, id: u32, line: &str) -> Option<Applied> {
        if self.omitted.contains(&id) {
            return Some(Applied::Done(String::new()));
        }
        if let Some(text) = self.written.get(&id) {
            return Some(Applied::Done(text.clone()));
        }
        if let Some(&(entity_type, reason)) = self.refused.get(&id) {
            return Some(Applied::Refused { entity_type, reason });
        }
        let Some(retyped) = self.retyped.get(&id)? else {
            return Some(Applied::Refused {
                entity_type: "IfcShapeRepresentation",
                reason: "no IFC2X3 representation type accepts all converted items",
            });
        };
        crate::step_log::replace_argument(line, REPRESENTATION_TYPE, &format!("'{retyped}'"))
            .map(Applied::Retyped)
    }

    /// Records written, to append after the source records.
    pub(crate) fn added(&mut self) -> Vec<String> {
        std::mem::take(&mut self.added)
    }

    /// The attribute values written without their source value: each populated `Normals` and `TagList`.
    pub(crate) fn values_dropped(&self) -> usize {
        self.normals + self.tag_lists
    }

    pub(crate) fn warnings(&self) -> Vec<String> {
        let mut out = Vec::new();
        if self.brep + self.surface > 0 {
            out.push(format!("{} tessellated face set(s) were written without IfcTriangulatedFaceSet or IfcPolygonalFaceSet, which IFC2X3 lacks: {} as IfcFacetedBrep, {} as IfcFaceBasedSurfaceModel (#12565).", self.brep + self.surface, self.brep, self.surface));
        }
        if self.unset > 0 {
            out.push(format!("{} face set(s) leave Closed unset and were written as IfcFaceBasedSurfaceModel, not as a solid (#12565).", self.unset));
        }
        if self.opened > 0 {
            out.push(format!("{} closed face set(s) lost a face or hole that may have had area, or kept faces that do not meet every edge once each way, and were written as IfcFaceBasedSurfaceModel, not as a solid (#12565).", self.opened));
        }
        if self.split > 0 {
            out.push(format!("{} closed face set(s) hold faces that share no point and were written as IfcFaceBasedSurfaceModel, one IfcConnectedFaceSet per body, not as a solid: an IfcClosedShell is one connected shell (#12565).", self.split));
        }

        let mut gone = vec![(self.normals, "face set Normals")];
        gone.extend(MAPS.iter().zip(self.maps).map(|(m, n)| (n, m.3)));
        gone.push((self.tag_lists, "IfcCartesianPointList3D TagList"));
        let gone: Vec<String> = gone
            .iter()
            .filter(|(n, _)| *n > 0)
            .map(|(n, what)| format!("{n} {what}"))
            .collect();
        if !gone.is_empty() {
            out.push(format!("{} dropped: IFC2X3 has no equivalent for a tessellated face set's normals, point labels, colours or textures (#12565).", gone.join(", ")));
        }
        if self.degenerate > 0 {
            out.push(format!("{} face(s) whose loop has fewer than three distinct points, or repeats one, were left out of their face set: IfcPolyLoop needs three, each once (#12565).", self.degenerate));
        }
        if self.holes > 0 {
            out.push(format!("{} inner loop(s) with fewer than three distinct points, or repeating one, were left out of their faces, which are written without that hole: IfcPolyLoop needs three, each once (#12565).", self.holes));
        }
        out
    }
}

/// The faces of an open set grouped into patches that share a point, as the face numbers of each, in order of first face: an `IfcConnectedFaceSet`'s faces are arcwise connected, so each patch becomes its own set.
pub(crate) fn patches(faces: &[crate::schema_tessellation_plan::Face]) -> Vec<Vec<usize>> {
    let mut parent: HashMap<usize, usize> = HashMap::new();
    fn find(parent: &mut HashMap<usize, usize>, p: usize) -> usize {
        let mut r = p;
        while let Some(&next) = parent.get(&r) {
            if next == r {
                break;
            }
            r = next;
        }
        // Path compression keeps a large mesh's chain of shared points short.
        let mut q = p;
        while q != r {
            let next = parent[&q];
            parent.insert(q, r);
            q = next;
        }
        r
    }
    for (outer, voids) in faces {
        let head = find(&mut parent, outer[0]);
        for &p in outer.iter().chain(voids.iter().flatten()) {
            let root = find(&mut parent, p);
            parent.insert(root, head);
        }
    }
    let mut order: Vec<usize> = Vec::new();
    let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
    for (i, (outer, _)) in faces.iter().enumerate() {
        let key = find(&mut parent, outer[0]);
        groups
            .entry(key)
            .or_insert_with(|| {
                order.push(key);
                Vec::new()
            })
            .push(i);
    }
    order
        .into_iter()
        .map(|k| groups.remove(&k).unwrap())
        .collect()
}

#[cfg(test)]
#[path = "schema_tessellation_tests.rs"]
mod tests;
