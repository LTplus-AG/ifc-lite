// SPDX-License-Identifier: MPL-2.0
//! IfcProjectedCRS + IfcMapConversion -> `ePSet_ProjectedCRS` + `ePSet_MapConversion` (#12564).
//! IFC2X3 has neither entity, and neither is an IfcRoot subtype, so a downgrade
//! used to refuse the whole file. buildingSMART's IFC2X3 georeferencing
//! convention carries the same data in two property sets on IfcProject, which
//! the georeference reader (`georef_pset.rs` in core) reads. This prepass reads
//! the records from the source, withholds them from the target
//! ([`GeorefPsets::drops`]) and writes the property sets
//! ([`GeorefPsets::added`]). It arms only for a source holding one
//! IfcProjectedCRS, at most one IfcMapConversion(Scaled) that names it from
//! the project's sole 3D context (the property sets georeference the whole
//! project), and nothing else naming either record, so no `#N` is left dangling and no second
//! georeference is left for the reader to choose between; any other file still
//! refuses as before. It also stays out of a source that already has a
//! georeferencing property set of any name the reader reads, on any object
//! (the reader keeps the first of each name and pairs them), and carries a conversion based map unit
//! only when the readers' label table gives its name the scale its
//! ConversionFactor states. Types come from the source, so only an unedited
//! full export arms it. Twin of `schema-converter-georef-psets.ts`.
use crate::schema_georef_records::{
    has_readable_project_length_unit, unit_label, unquoted, Index, Records,
};
use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_structural_values::{bare_measure, step_string};
use ifc_lite_core::parser::{read_step_number, skip_step_trivia, StepNumber};
use ifc_lite_core::step_encoding::decode_step_literal;
use std::collections::HashSet;

const CRS: &str = "IFCPROJECTEDCRS";
const CONVERSIONS: [&str; 2] = ["IFCMAPCONVERSION", "IFCMAPCONVERSIONSCALED"];

#[derive(Default)]
pub(crate) struct GeorefPsets {
    /// The source records written as property sets instead.
    omitted: HashSet<u32>,
    added: Vec<String>,
    warning: Option<String>,
}

/// One property set to write: its name and its `(name, value)` properties.
struct Draft {
    name: &'static str,
    properties: Vec<(String, String)>,
}

/// The `ePSet_ProjectedCRS` draft of the IfcProjectedCRS `crs`, or `None` when a value cannot be carried.
fn crs_draft(rec: &Records, from: &str, crs: u32) -> Option<Draft> {
    let attributes = crate::schema_convert::schema_attribute_names(from, CRS)?;
    let slots = rec.slots(crs).filter(|s| s.len() == attributes.len())?;
    let mut properties = Vec::new();
    for (name, token) in attributes.iter().zip(&slots) {
        if slot_unset(token) {
            continue;
        }
        let value = if *name == "MapUnit" {
            format!("IFCLABEL({})", unit_label(rec, slot_ref(token)?)?)
        } else {
            let kind = if *name == "Description" {
                "IFCTEXT"
            } else {
                "IFCLABEL"
            };
            format!("{kind}({})", step_string(token)?)
        };
        properties.push(((*name).to_string(), value));
    }
    Some(Draft {
        name: "ePSet_ProjectedCRS",
        properties,
    })
}

/// Whether a CoordinateSpaceDimension token is the STEP integer 3, in any spelling (`3`, `+3`, `03`).
fn is_three(token: &str) -> bool {
    let bytes = token.as_bytes();
    let Some(start) = skip_step_trivia(bytes, 0) else {
        return false;
    };
    read_step_number(&bytes[start..]).is_some_and(|(number, len)| {
        matches!(number, StepNumber::Integer(3))
            && skip_step_trivia(bytes, start + len) == Some(bytes.len())
    })
}

/// Whether `context` is the one 3D IfcGeometricRepresentationContext IfcProject `host` lists.
/// The IFC2X3 property set georeferences the whole project, which is that context's
/// georeference only when no other 3D context stands beside it.
fn sole_model_context(rec: &Records, host: u32, context: Option<u32>) -> bool {
    let Some(contexts) = rec.slots(host).and_then(|s| list_items(s.get(7)?)) else {
        return false;
    };
    // RepresentationContexts is a SET: a context listed twice is still one.
    let models: HashSet<u32> = contexts
        .iter()
        .filter_map(|item| slot_ref(item))
        .filter(|&id| {
            rec.type_of(id)
                .is_some_and(|ty| ty.eq_ignore_ascii_case("IFCGEOMETRICREPRESENTATIONCONTEXT"))
                && rec
                    .slots(id)
                    .is_some_and(|s| s.get(2).is_some_and(|d| is_three(d)))
        })
        .collect();
    models.len() == 1 && context.is_some_and(|id| models.contains(&id))
}

/// The draft of the map conversion `conversion`, which must name `crs` as its TargetCRS
/// and the project's sole 3D context as its SourceCRS.
fn conversion_draft(
    rec: &Records,
    from: &str,
    conversion: u32,
    crs: u32,
    host: u32,
) -> Option<Draft> {
    let ty = rec.type_of(conversion)?.to_ascii_uppercase();
    let attributes = crate::schema_convert::schema_attribute_names(from, &ty)?;
    let slots = rec.slots(conversion)?;
    // SourceCRS (the model's own context) and TargetCRS (the IfcProjectedCRS) are the property set's host and its pair.
    if slots.len() != attributes.len()
        || slot_ref(&slots[1]) != Some(crs)
        || !sole_model_context(rec, host, slot_ref(&slots[0]))
    {
        return None;
    }
    let mut properties = Vec::new();
    for (name, token) in attributes.iter().zip(&slots).skip(2) {
        if slot_unset(token) {
            continue;
        }
        let kind = if matches!(*name, "Eastings" | "Northings" | "OrthogonalHeight") {
            "IFCLENGTHMEASURE"
        } else {
            "IFCREAL"
        };
        let (number, _) = bare_measure(token, kind)?;
        properties.push(((*name).to_string(), format!("{kind}({number})")));
    }
    Some(Draft {
        name: if ty == "IFCMAPCONVERSION" {
            "ePSet_MapConversion"
        } else {
            "ePSet_MapConversionScaled"
        },
        properties,
    })
}

/// The georeferencing property set names the reader reads (`georef_pset.rs` in core).
const GEOREF_SETS: [&str; 5] = [
    "ePSet_MapConversion",
    "ePSet_MapConversionScaled",
    "ePSet_RigidOperation",
    "ePSet_ProjectedCRS",
    "ePSet_GeographicCRS",
];

/// Whether the source already has a georeferencing property set, of any name the reader reads, on
/// any object or on none: the reader keeps the first set of each name anywhere in the file, by its
/// decoded name, and pairs the sets it finds, so one more would leave it the older or a pair the
/// source never stated.
fn has_georef_set(rec: &Records) -> bool {
    rec.ids("IFCPROPERTYSET").into_iter().any(|set| {
        rec.slots(set).is_some_and(|slots| {
            slots
                .get(2)
                .and_then(|name| step_string(name))
                .and_then(|name| decode_step_literal(name.as_bytes()))
                .is_some_and(|name| {
                    GEOREF_SETS
                        .iter()
                        .any(|known| known.eq_ignore_ascii_case(&name))
                })
        })
    })
}

/// Whether nothing else names the targets: the conversions name the CRS once each, and nothing names a conversion.
fn named_only_by_each_other(
    content: &[u8],
    index: &Index<'_>,
    crs: u32,
    conversions: &[u32],
) -> bool {
    let targets: HashSet<u32> = std::iter::once(crs)
        .chain(conversions.iter().copied())
        .collect();
    let (mut crs_named, mut conversion_named) = (0usize, 0usize);
    let mut refs = Vec::new();
    for &(_, start, end) in index.values() {
        let line = &content[start..end];
        // Only the arguments name anything: the record's own `#id=` is not a reference to it.
        let Some(open) = line.iter().position(|&b| b == b'(') else {
            continue;
        };
        refs.clear();
        crate::step_text::refs_in_line(&line[open..], &mut refs);
        if !refs.iter().any(|r| targets.contains(r)) {
            continue;
        }
        if refs.contains(&crs) {
            crs_named += 1;
        }
        if refs.iter().any(|r| conversions.contains(r)) {
            conversion_named += 1;
        }
    }
    crs_named == conversions.len() && conversion_named == 0
}

/// The records of every draft with properties: its properties, the set, and the relationship naming `host`; `None` when the allocator runs out.
fn write_drafts(
    drafts: &[Draft],
    owner: &str,
    host: (u32, &str),
    allocate: &mut dyn FnMut() -> Option<u32>,
) -> Option<Vec<String>> {
    let mut added = Vec::new();
    for draft in drafts {
        let ids = (0..draft.properties.len() + 2)
            .map(|_| allocate())
            .collect::<Option<Vec<_>>>()?;
        let (property_ids, set, rel) = (
            &ids[..draft.properties.len()],
            ids[draft.properties.len()],
            ids[draft.properties.len() + 1],
        );
        // Seeds name the IfcProject (the records carried have no GlobalId of their own, and an express id says nothing across files), so a re-export of the same project writes the same GlobalIds and another project writes others.
        let seed = format!("ifc2x3-georef:{}:{}", draft.name, host.1);
        let (guid, rel_guid) = (
            crate::merged::deterministic_global_id(&seed),
            crate::merged::deterministic_global_id(&format!("{seed}:rel")),
        );
        added.extend(
            property_ids
                .iter()
                .zip(&draft.properties)
                .map(|(id, (name, value))| {
                    format!("#{id}=IFCPROPERTYSINGLEVALUE('{name}',$,{value},$);")
                }),
        );
        let list = property_ids
            .iter()
            .map(|id| format!("#{id}"))
            .collect::<Vec<_>>()
            .join(",");
        added.push(format!(
            "#{set}=IFCPROPERTYSET('{guid}',{owner},'{}',$,({list}));",
            draft.name
        ));
        added.push(format!(
            "#{rel}=IFCRELDEFINESBYPROPERTIES('{rel_guid}',{owner},$,$,(#{}),#{set});",
            host.0
        ));
    }
    Some(added)
}

impl GeorefPsets {
    /// Reads an IFC4 or IFC4X3 source being written as IFC2X3; anything else arms nothing.
    /// `allocate` is the writer's express-id allocator, used only once the whole georeference is readable.
    #[inline(never)]
    pub(crate) fn scan(
        content: &[u8],
        from: &str,
        to: &str,
        kept: &dyn Fn(u32, usize) -> bool,
        allocate: &mut dyn FnMut() -> Option<u32>,
        no_property_mutations: bool,
    ) -> Self {
        let mut out = Self::default();
        // A property mutation can name a record this omits, and the relationship it synthesizes would dangle.
        if !(no_property_mutations && to == "IFC2X3" && (from == "IFC4" || from == "IFC4X3")) {
            return out;
        }
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        let mut needed = false;
        while let Some((_, ty, _, _)) = scanner.next_entity() {
            if ty.eq_ignore_ascii_case(CRS) {
                needed = true;
                break;
            }
        }
        if !needed {
            return out;
        }
        let mut index = Index::new();
        let mut hosts = Vec::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            if !kept(id, start) {
                continue;
            }
            if ty.eq_ignore_ascii_case("IFCPROJECT") {
                hosts.push(id);
            }
            index.insert(id, (ty, start, end));
        }
        out.read(content, from, &index, &hosts, allocate);
        out
    }

    fn read(
        &mut self,
        content: &[u8],
        from: &str,
        index: &Index<'_>,
        hosts: &[u32],
        allocate: &mut dyn FnMut() -> Option<u32>,
    ) {
        let rec = Records { content, index };
        let crs_ids = rec.ids(CRS);
        let conversions: Vec<u32> = CONVERSIONS.iter().flat_map(|kind| rec.ids(kind)).collect();
        // The IfcProject that already stands: the first one in the file, by the id the file gives it.
        let host = hosts.iter().copied().find(|&id| {
            rec.type_of(id)
                .is_some_and(|ty| ty.eq_ignore_ascii_case("IFCPROJECT"))
        });
        let ([crs], true, Some(host)) = (crs_ids.as_slice(), conversions.len() <= 1, host) else {
            return;
        };
        if !has_readable_project_length_unit(&rec, host) {
            return;
        }
        let host_slots = rec.slots(host);
        let Some(host_guid) = host_slots
            .as_ref()
            .and_then(|s| step_string(s.first()?))
            .and_then(unquoted)
            .map(str::to_string)
        else {
            return;
        };
        let mut drafts = Vec::new();
        let Some(draft) = crs_draft(&rec, from, *crs) else {
            return;
        };
        drafts.push(draft);
        if let Some(&conversion) = conversions.first() {
            let Some(draft) = conversion_draft(&rec, from, conversion, *crs, host) else {
                return;
            };
            drafts.push(draft);
        }
        if has_georef_set(&rec) || !named_only_by_each_other(content, index, *crs, &conversions) {
            return;
        }
        let owner = match host_slots.as_ref().and_then(|s| s.get(1)) {
            Some(owner) if slot_unset(owner) => "$".to_string(),
            Some(owner) => match slot_ref(owner) {
                Some(id) => format!("#{id}"),
                None => return,
            },
            None => return,
        };
        drafts.retain(|draft| !draft.properties.is_empty());
        let Some(added) = write_drafts(&drafts, &owner, (host, &host_guid), allocate) else {
            return;
        };
        let names = drafts
            .iter()
            .map(|draft| draft.name)
            .collect::<Vec<_>>()
            .join(" and ");
        let targets: HashSet<u32> = std::iter::once(*crs)
            .chain(conversions.iter().copied())
            .collect();
        let mut msg = format!(
            "{} IfcProjectedCRS/IfcMapConversion record(s) are written as the {names} propert{} of IfcProject #{host}: IFC2X3 has neither entity (#12564).",
            targets.len(), if drafts.len() == 1 { "y set" } else { "y sets" }
        );
        if drafts.len() == 1 && drafts[0].name == "ePSet_ProjectedCRS" {
            msg.push_str(" The CRS remains in the file as ePSet_ProjectedCRS, but is not returned on readback when none of ePSet_MapConversion, ePSet_MapConversionScaled, or ePSet_RigidOperation exists (#12665).");
        }
        self.warning = (!drafts.is_empty()).then_some(msg);
        self.added = added;
        self.omitted = targets;
    }

    /// Whether the writer leaves out source record `id`: it is written as property sets instead.
    pub(crate) fn drops(&self, id: u32) -> bool {
        self.omitted.contains(&id)
    }

    /// The property sets, their properties and the IfcRelDefinesByProperties naming the IfcProject.
    pub(crate) fn added(&mut self) -> Vec<String> {
        std::mem::take(&mut self.added)
    }

    pub(crate) fn warnings(&self) -> Option<String> {
        self.warning.clone()
    }
}

#[cfg(test)]
#[path = "schema_georef_psets_tests.rs"]
mod tests;
