// SPDX-License-Identifier: MPL-2.0
//! Reading a source for the tessellation conversion (#12565): the records
//! that matter, the sets the pre-pass can write with their faces planned, the
//! representations over them and their IFC2X3 labels.
//! Part of `schema_tessellation.rs`.

use ifc_lite_core::slot::{IfcBooleanResult, IfcIndexedPolygonalFaceWithVoids};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_tessellation_omit::{
    COLOUR_MAP, POLYGONAL_TEXTURE_MAP, TEXTURE_INDICES, TEXTURE_INDICES_WITH_VOIDS, TEXTURE_MAP,
};
use crate::schema_tessellation_plan::{index_list, plan_faces, read_points, shell, Face, Plan, Point, Shell};

pub(crate) const TRIANGULATED: &str = "IFCTRIANGULATEDFACESET";
pub(crate) const POLYGONAL: &str = "IFCPOLYGONALFACESET";
pub(crate) const POINTS: &str = "IFCCARTESIANPOINTLIST3D";
pub(crate) const FACE: &str = "IFCINDEXEDPOLYGONALFACE";
pub(crate) const FACE_WITH_VOIDS: &str = "IFCINDEXEDPOLYGONALFACEWITHVOIDS";
pub(crate) const SHAPE: &str = "IFCSHAPEREPRESENTATION";
pub(crate) const STYLED: &str = "IFCSTYLEDITEM";
pub(crate) const REPRESENTATION_TYPE: usize = 2;
/// IFC4's `IfcBooleanResult` and its subtype, which keeps its operand slots.
const BOOLEAN_RESULTS: [&str; 2] = ["IFCBOOLEANRESULT", "IFCBOOLEANCLIPPINGRESULT"];

pub(crate) struct Span {
    pub(crate) start: usize,
    pub(crate) end: usize,
}

/// A closed set whose parts touch at a point without sharing an edge there: refused at its record, with what it names.
pub(crate) struct Refusal {
    pub(crate) id: u32,
    pub(crate) entity_type: &'static str,
    pub(crate) points: u32,
    pub(crate) face_records: Vec<u32>,
}

pub(crate) struct Set {
    pub(crate) id: u32,
    pub(crate) closed: bool,
    /// Marked closed, but a face or hole that may have had area was left out, or the faces kept do not meet every edge once each way: written as a surface model.
    pub(crate) opened: bool,
    pub(crate) unset: bool,
    /// Marked closed, but the faces fall into patches that share no point: an `IfcClosedShell` is one connected shell, so each patch is a face set of a surface model.
    pub(crate) split: bool,
    pub(crate) normals: bool,
    pub(crate) points: u32,
    /// The polygonal face records it names; empty for a triangulated set.
    pub(crate) face_records: Vec<u32>,
    pub(crate) list: Rc<Vec<Point>>,
    pub(crate) plan: Plan,
}

fn text(content: &[u8], s: &Span) -> String {
    String::from_utf8_lossy(&content[s.start..s.end]).into_owned()
}

/// Whether the slot is the string `Tessellation` or `SurfaceOrSolidModel`, in any case, escapes decoded:
/// IFC2X3 has neither label (`IfcShapeRepresentation` WR24), so a representation over converted sets is retyped.
fn is_retyped_label(slot: &str) -> bool {
    let bare = crate::step_slot::without_comments(slot);
    ifc_lite_core::step_encoding::decode_step_literal(bare.as_bytes()).is_some_and(|t| {
        t.eq_ignore_ascii_case("tessellation") || t.eq_ignore_ascii_case("surfaceorsolidmodel")
    })
}

/// The tessellation-related records of a source: their types, spans, and the sets in file order.
pub(crate) struct Index<'a> {
    pub(crate) content: &'a [u8],
    pub(crate) kinds: HashMap<u32, String>,
    pub(crate) spans: HashMap<u32, Span>,
    pub(crate) order: Vec<u32>,
    /// The Boolean results, read for their operands only once a set would be a surface model (#12742).
    booleans: Vec<Span>,
}

impl<'a> Index<'a> {
    pub(crate) fn read(content: &'a [u8], kept: &dyn Fn(u32, usize) -> bool) -> Self {
        let mut index = Index {
            content,
            kinds: HashMap::new(),
            spans: HashMap::new(),
            order: Vec::new(),
            booleans: Vec::new(),
        };
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            if !kept(id, start) {
                continue;
            }
            let ty = ty.to_ascii_uppercase();
            if BOOLEAN_RESULTS.contains(&ty.as_str()) {
                index.booleans.push(Span { start, end });
                continue;
            }
            let related = matches!(
                ty.as_str(),
                TRIANGULATED
                    | POLYGONAL
                    | POINTS
                    | FACE
                    | FACE_WITH_VOIDS
                    | COLOUR_MAP
                    | TEXTURE_MAP
                    | POLYGONAL_TEXTURE_MAP
                    | TEXTURE_INDICES
                    | TEXTURE_INDICES_WITH_VOIDS
                    | SHAPE
                    | STYLED
            );
            if related || existing_item_kind(&ty).is_some() {
                if ty == TRIANGULATED || ty == POLYGONAL {
                    index.order.push(id);
                }
                index.spans.insert(id, Span { start, end });
                index.kinds.insert(id, ty);
            }
        }
        index
    }

    /// What a Boolean result names as an operand, or `None` when a Boolean record cannot be read. The TypeScript twin is `booleanOperands`.
    fn operands(&self) -> Option<HashSet<u32>> {
        let at = IfcBooleanResult::FIRST_OPERAND.index()..=IfcBooleanResult::SECOND_OPERAND.index();
        let mut operands = HashSet::new();
        for span in &self.booleans {
            let (_, slots) = crate::step_log::read_slots(&text(self.content, span))?;
            for slot in slots.get(at.clone())? {
                if let Some(id) = slot_ref(slot) {
                    operands.insert(id);
                } else if !slot_unset(slot) {
                    return None;
                }
            }
        }
        Some(operands)
    }

    fn read_record(&self, id: u32) -> Option<(String, Vec<String>)> {
        crate::step_log::read_slots(&text(self.content, self.spans.get(&id)?))
    }

    fn type_of(&self, id: u32) -> Option<&str> {
        self.kinds.get(&id).map(String::as_str)
    }

    fn faces_of(&self, token: &str) -> Option<Vec<u32>> {
        let refs: Vec<u32> = list_items(token)?
            .iter()
            .map(|m| slot_ref(m))
            .collect::<Option<_>>()?;
        (!refs.is_empty()
            && refs
                .iter()
                .all(|r| matches!(self.type_of(*r), Some(FACE | FACE_WITH_VOIDS))))
        .then_some(refs)
    }

    /// The faces of a set as its CoordIndex or face records spell them, before any index is resolved.
    fn raw_faces(&self, triangles: bool, slots: &[String]) -> Option<Vec<Face>> {
        if triangles {
            let triples = list_items(&slots[3]).filter(|t| !t.is_empty())?;
            return triples
                .iter()
                .map(|t| match index_list(t) {
                    Some(i) if i.len() == 3 => Some((i, Vec::new())),
                    _ => None,
                })
                .collect();
        }
        self.faces_of(&slots[2])?
            .into_iter()
            .map(|f| {
                let (fty, fs) = self.read_record(f)?;
                let outer = fs.first().and_then(|t| index_list(t))?;
                let voids: Vec<Vec<usize>> = if fty == FACE_WITH_VOIDS {
                    fs.get(IfcIndexedPolygonalFaceWithVoids::INNER_COORD_INDICES.index())
                        .and_then(|t| list_items(t))
                        .and_then(|m| m.iter().map(|v| index_list(v)).collect())?
                } else {
                    Vec::new()
                };
                Some((outer, voids))
            })
            .collect()
    }

    /// The sets the pre-pass can read and write, in file order: what they name, whether Closed is stated, and their planned faces; and the closed sets it reads but refuses.
    pub(crate) fn sets(&self) -> (Vec<Set>, Vec<Refusal>) {
        let mut lists: HashMap<u32, Option<Rc<Vec<Point>>>> = HashMap::new();
        let (mut sets, mut refused): (Vec<Set>, Vec<Refusal>) = (Vec::new(), Vec::new());
        // Read only once a set would be a surface model: most models have none.
        let mut operands: Option<Option<HashSet<u32>>> = None;
        for &id in &self.order {
            let Some((ty, slots)) = self.read_record(id) else {
                continue;
            };
            let triangles = ty == TRIANGULATED;
            let (closed_at, pn_at, arity) = if triangles { (2, 4, 5) } else { (1, 3, 4) };
            if slots.len() != arity {
                continue;
            }
            let Some(points) = slot_ref(&slots[0]).filter(|p| self.type_of(*p) == Some(POINTS))
            else {
                continue;
            };
            let closed = crate::step_slot::without_comments(&slots[closed_at]).to_ascii_uppercase();
            if !matches!(closed.as_str(), ".T." | ".F." | "$") {
                continue;
            }
            let face_records = if triangles {
                Vec::new()
            } else {
                match self.faces_of(&slots[2]) {
                    Some(faces) => faces,
                    None => continue,
                }
            };
            let list = lists
                .entry(points)
                .or_insert_with(|| {
                    let (_, point_slots) = self.read_record(points)?;
                    read_points(point_slots.first()?).map(Rc::new)
                })
                .clone();
            let Some(list) = list else { continue };
            let plan = self
                .raw_faces(triangles, &slots)
                .and_then(|raw| plan_faces(&list, &slots[pn_at], &raw));
            let Some(plan) = plan else { continue };
            // A declared closed set must still meet each edge once each way, and be one 2-manifold shell.
            let closes = if closed == ".T." && !plan.opened { shell(&plan.faces, &list) } else { Shell::Open };
            // Parts touching at a point are refused even beside a separate part: the policy is the contact's, not the patch count's.
            if closes == Shell::Touching {
                refused.push(Refusal { id, entity_type: if triangles { TRIANGULATED } else { POLYGONAL }, points, face_records });
                continue;
            }
            let opened = closed == ".T." && closes == Shell::Open;
            let split = closed == ".T."
                && !opened
                && crate::schema_tessellation::patches(&plan.faces).len() > 1;
            let solid = closed == ".T." && !opened && !split;
            // IFC2X3's `IfcBooleanOperand` has no surface model: left out, so the export refuses it (#12742).
            if !solid
                && operands
                    .get_or_insert_with(|| self.operands())
                    .as_ref()
                    .is_none_or(|set| set.contains(&id))
            {
                continue;
            }
            sets.push(Set {
                id,
                closed: solid,
                opened,
                split,
                unset: closed == "$",
                normals: triangles && !slot_unset(&slots[1]),
                points,
                face_records,
                list,
                plan,
            });
        }
        (sets, refused)
    }

    pub(crate) fn representations(&self, sets: &[Set], refused: &[Refusal]) -> HashMap<u32, Option<&'static str>> {
        let by_id: HashMap<u32, usize> = sets.iter().enumerate().map(|(i, s)| (s.id, i)).collect();
        let refused: HashSet<u32> = refused.iter().map(|r| r.id).collect();
        let mut reps: HashMap<u32, Option<&'static str>> = HashMap::new();
        for (&id, ty) in &self.kinds {
            if ty != SHAPE {
                continue;
            }
            let Some((_, slots)) = self.read_record(id) else {
                continue;
            };
            if slots.len() <= 3 || !is_retyped_label(&slots[REPRESENTATION_TYPE]) {
                continue;
            }
            let Some(refs) = list_items(&slots[3])
                .and_then(|m| m.iter().map(|r| slot_ref(r)).collect::<Option<Vec<u32>>>())
            else {
                continue;
            };
            let items: Vec<u32> = refs
                .into_iter()
                .filter(|r| self.type_of(*r) != Some(STYLED))
                .collect();
            // A representation over a refused set is left to that set's refusal, the reason the export gives.
            if !items.iter().any(|item| by_id.contains_key(item))
                || items.iter().any(|item| refused.contains(item))
            {
                continue;
            }
            let kinds: Vec<_> = items.iter().map(|item| {
                if let Some(&i) = by_id.get(item) {
                    return if sets[i].closed { ItemKind::Brep } else { ItemKind::Surface };
                }
                self.type_of(*item).and_then(existing_item_kind).unwrap_or(ItemKind::Unsupported)
            }).collect();
            let label = if kinds.iter().all(|kind| matches!(kind, ItemKind::Brep)) {
                Some("Brep")
            } else if kinds.iter().all(|kind| matches!(kind, ItemKind::Brep | ItemKind::Surface)) {
                Some("SurfaceModel")
            } else if kinds.iter().all(|kind| matches!(kind, ItemKind::Brep | ItemKind::Solid)) {
                Some("SolidModel")
            } else {
                None
            };
            reps.insert(id, label);
        }
        reps
    }
}

enum ItemKind {
    Brep,
    Surface,
    Solid,
    Unsupported,
}

// Concrete IFC2X3 item types accepted by IfcShapeRepresentationTypes.
fn existing_item_kind(kind: &str) -> Option<ItemKind> {
    match kind {
        "IFCFACETEDBREP" | "IFCFACETEDBREPWITHVOIDS" => Some(ItemKind::Brep),
        "IFCFACEBASEDSURFACEMODEL" | "IFCSHELLBASEDSURFACEMODEL" => Some(ItemKind::Surface),
        "IFCCSGSOLID" | "IFCEXTRUDEDAREASOLID" | "IFCREVOLVEDAREASOLID"
            | "IFCSURFACECURVESWEPTAREASOLID" | "IFCSWEPTDISKSOLID" => Some(ItemKind::Solid),
        _ => None,
    }
}
