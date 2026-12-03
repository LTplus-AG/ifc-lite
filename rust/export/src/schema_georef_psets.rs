// SPDX-License-Identifier: MPL-2.0
//! IfcProjectedCRS + IfcMapConversion -> `ePSet_ProjectedCRS` + `ePSet_MapConversion` (#12564).
//! IFC2X3 has neither entity, and neither is an IfcRoot subtype, so a downgrade
//! used to refuse the whole file. buildingSMART's IFC2X3 georeferencing
//! convention carries the same data in two property sets on IfcProject, which
//! the georeference reader (`georef_pset.rs` in core) reads. This prepass reads
//! the records from the source, withholds them from the target
//! ([`GeorefPsets::drops`]) and writes the property sets
//! ([`GeorefPsets::added`]). It arms only for a source holding one
//! IfcProjectedCRS, at most one IfcMapConversion(Scaled) that names it, and
//! nothing else naming either record, so no `#N` is left dangling and no second
//! georeference is left for the reader to choose between; any other file still
//! refuses as before. Types come from the source, so only an unedited full
//! export arms it. Twin of `schema-converter-georef-psets.ts`.
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::schema_structural_values::{bare_measure, step_string};
use std::collections::{BTreeMap, HashSet};

const CRS: &str = "IFCPROJECTEDCRS";
const CONVERSIONS: [&str; 2] = ["IFCMAPCONVERSION", "IFCMAPCONVERSIONSCALED"];

#[derive(Default)]
pub(crate) struct GeorefPsets {
    /// The source records written as property sets instead.
    omitted: HashSet<u32>,
    added: Vec<String>,
    warning: Option<String>,
}

/// One property set to write: its name, its `(name, value)` properties and the source record it comes from.
struct Draft {
    name: &'static str,
    properties: Vec<(String, String)>,
    source: u32,
}

type Index<'a> = BTreeMap<u32, (&'a str, usize, usize)>;

/// The enum member of `token` (`.METRE.` -> `METRE`), upper-cased.
fn enum_name(token: &str) -> Option<String> {
    let text = crate::step_slot::without_comments(token);
    let inner = text.strip_prefix('.')?.strip_suffix('.')?;
    (!inner.is_empty()
        && inner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_'))
    .then(|| inner.to_ascii_uppercase())
}

/// The `MapUnit` label the georeference reader takes for a length unit record: an SI unit as its
/// prefix and name (`MILLIMETRE`), a conversion based unit as its Name. None for any other record,
/// so the file stays refused instead of changing its map unit.
fn unit_label(slots: &[String], ty: &str) -> Option<String> {
    if slots.len() != 4 || enum_name(&slots[1]).as_deref() != Some("LENGTHUNIT") {
        return None;
    }
    if ty.eq_ignore_ascii_case("IFCSIUNIT") {
        let prefix = if slot_unset(&slots[2]) {
            String::new()
        } else {
            enum_name(&slots[2])?
        };
        return (enum_name(&slots[3]).as_deref() == Some("METRE"))
            .then(|| format!("'{prefix}METRE'"));
    }
    let name = if ty.eq_ignore_ascii_case("IFCCONVERSIONBASEDUNIT") {
        step_string(&slots[2])
    } else {
        None
    };
    name.filter(|name| name.len() > 2).map(str::to_string)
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
    ) -> Self {
        let mut out = Self::default();
        if !(to == "IFC2X3" && (from == "IFC4" || from == "IFC4X3")) {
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
        let ids = |kind: &str| {
            index
                .iter()
                .filter(|(_, (ty, _, _))| ty.eq_ignore_ascii_case(kind))
                .map(|(&id, _)| id)
                .collect::<Vec<_>>()
        };
        let slots = |id: u32| {
            index.get(&id).and_then(|&(_, start, end)| {
                crate::step_log::read_slots(&String::from_utf8_lossy(&content[start..end]))
                    .map(|(_, s)| s)
            })
        };
        let crs_ids = ids(CRS);
        let conversions: Vec<u32> = CONVERSIONS.iter().flat_map(|kind| ids(kind)).collect();
        // The IfcProject that already stands: the first one in the file, by the id the file gives it.
        let hosts: Vec<u32> = hosts
            .iter()
            .copied()
            .filter(|id| {
                index
                    .get(id)
                    .is_some_and(|&(ty, _, _)| ty.eq_ignore_ascii_case("IFCPROJECT"))
            })
            .collect();
        let ([crs], true, Some(&host)) =
            (crs_ids.as_slice(), conversions.len() <= 1, hosts.first())
        else {
            return;
        };
        let names = |ty: &str| crate::schema_convert::schema_attribute_names(from, ty);

        let (Some(attributes), Some(crs_slots)) = (names(CRS), slots(*crs)) else {
            return;
        };
        if crs_slots.len() != attributes.len() {
            return;
        }
        let mut drafts = Vec::new();
        let mut properties = Vec::new();
        for (name, token) in attributes.iter().zip(&crs_slots) {
            if slot_unset(token) {
                continue;
            }
            let value = if *name == "MapUnit" {
                let Some(unit) = slot_ref(token) else { return };
                let Some(&(ty, _, _)) = index.get(&unit) else {
                    return;
                };
                let Some(label) = slots(unit).and_then(|s| unit_label(&s, ty)) else {
                    return;
                };
                format!("IFCLABEL({label})")
            } else {
                let Some(text) = step_string(token) else {
                    return;
                };
                format!(
                    "{}({text})",
                    if *name == "Description" {
                        "IFCTEXT"
                    } else {
                        "IFCLABEL"
                    }
                )
            };
            properties.push(((*name).to_string(), value));
        }
        drafts.push(Draft {
            name: "ePSet_ProjectedCRS",
            properties,
            source: *crs,
        });

        if let Some(&conversion) = conversions.first() {
            let ty = index[&conversion].0.to_ascii_uppercase();
            let (Some(attributes), Some(slots)) = (names(&ty), slots(conversion)) else {
                return;
            };
            // SourceCRS (the model's own context) and TargetCRS (the IfcProjectedCRS) are the property set's host and its pair.
            if slots.len() != attributes.len() || slot_ref(&slots[1]) != Some(*crs) {
                return;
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
                let Some((number, _)) = bare_measure(token, kind) else {
                    return;
                };
                properties.push(((*name).to_string(), format!("{kind}({number})")));
            }
            drafts.push(Draft {
                name: if ty == "IFCMAPCONVERSION" {
                    "ePSet_MapConversion"
                } else {
                    "ePSet_MapConversionScaled"
                },
                properties,
                source: conversion,
            });
        }

        // Nothing else may name them: the conversion names the CRS once, and nothing names the conversion.
        let targets: HashSet<u32> = std::iter::once(*crs)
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
            if refs.contains(crs) {
                crs_named += 1;
            }
            if refs.iter().any(|r| conversions.contains(r)) {
                conversion_named += 1;
            }
        }
        if crs_named != conversions.len() || conversion_named != 0 {
            return;
        }

        let Some(owner) = slots(host).and_then(|s| s.get(1).cloned()) else {
            return;
        };
        let owner = if slot_unset(&owner) {
            "$".to_string()
        } else if let Some(id) = slot_ref(&owner) {
            format!("#{id}")
        } else {
            return;
        };
        drafts.retain(|draft| !draft.properties.is_empty());
        let mut added = Vec::new();
        for draft in &drafts {
            let Some(ids) = (0..draft.properties.len() + 2)
                .map(|_| allocate())
                .collect::<Option<Vec<_>>>()
            else {
                return;
            };
            let (property_ids, set, rel) = (
                &ids[..draft.properties.len()],
                ids[draft.properties.len()],
                ids[draft.properties.len() + 1],
            );
            // Seeds name the source record, so a re-export of the same file writes the same GlobalIds.
            let seed = format!("ifc2x3-georef:{}:#{}", draft.name, draft.source);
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
                "#{rel}=IFCRELDEFINESBYPROPERTIES('{rel_guid}',{owner},$,$,(#{host}),#{set});"
            ));
        }
        let names = drafts
            .iter()
            .map(|draft| draft.name)
            .collect::<Vec<_>>()
            .join(" and ");
        self.warning = Some(format!(
            "{} IfcProjectedCRS/IfcMapConversion record(s) are written as the {names} propert{} of IfcProject #{host}: IFC2X3 has neither entity (#12564).",
            targets.len(), if drafts.len() == 1 { "y set" } else { "y sets" }
        ));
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
