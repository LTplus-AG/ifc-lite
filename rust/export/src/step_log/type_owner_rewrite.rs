// SPDX-License-Identifier: MPL-2.0
//! Write each changed type object's HasPropertySets once (#15104).
use super::generate::{pset_token, resolve_owned, HAS_PROPERTY_SETS_SLOT};
use super::ledger::Kind;
use super::lines::replace_argument;
use super::pass::Pass;
use super::values::Unwritable;

pub(crate) fn rewrite_type_owners(
    pass: &mut Pass<'_, '_>,
    owned_by_host: &[(u32, Vec<(String, u32)>)],
) -> Result<(), Unwritable> {
    for (host, names) in pass.type_owned_names.clone() {
        if !pass.will_be_emitted(host) {
            continue;
        }
        let replacements =
            owned_by_host.iter().rev().find(|(h, _)| *h == host).map(|(_, r)| r.as_slice()).unwrap_or(&[]);
        let original = pass.type_owned_ids.get(&host).cloned().unwrap_or_default();
        let resolved = resolve_owned(pass, host, &original, &names, replacements);
        let emitted: Vec<u32> = resolved.iter().copied().filter(|&id| !pass.is_omitted(id)).collect();
        if pass.is_overlay_created(host) {
            let value = if emitted.is_empty() {
                serde_json::Value::Null
            } else {
                serde_json::Value::Array(emitted.iter().map(|id| serde_json::Value::String(format!("#{id}"))).collect())
            };
            match pass.overlay_type_owned.iter_mut().find(|(e, _)| *e == host) {
                Some(entry) => entry.1 = value,
                None => pass.overlay_type_owned.push((host, value)),
            }
            continue;
        }
        let Some(source_line) = pass.src.line(host).map(|l| l.into_owned()) else {
            pass.warnings.push(format!(
                "Type object #{host}: no source bytes were available to rewrite, so its property-set change was not applied and no line was written for it."
            ));
            continue;
        };
        let (mutated, mut delivery) = pass.mutate_line(host, &source_line)?;
        let upper = pass.type_of(host).unwrap_or_default();
        std::mem::take(&mut delivery.rounded).report(pass, host, &upper);
        let pre_narrow = replace_argument(&mutated, HAS_PROPERTY_SETS_SLOT, &pset_token(&resolved));
        let (line, repointed, changed) = match pre_narrow {
            Some(unfiltered) => {
                let changed = unfiltered != source_line;
                let line = if emitted.len() == resolved.len() {
                    unfiltered
                } else {
                    replace_argument(&mutated, HAS_PROPERTY_SETS_SLOT, &pset_token(&emitted)).unwrap_or(mutated)
                };
                (line, true, changed)
            }
            None => {
                let changed = mutated != source_line;
                (mutated, false, changed)
            }
        };
        if !repointed {
            pass.warnings.push(format!(
                "Type object #{host}: its source line does not parse as a STEP record with a HasPropertySets slot (slot {HAS_PROPERTY_SETS_SLOT}), so its property-set change was not applied. The line was kept as it stands, carrying the session's other edits, rather than dropped — but any replacement property set this export generated for it is unreferenced. Repair the record in the source file and export again."
            ));
        }
        pass.rewritten_lines.push((host, line));
        if changed {
            if repointed {
                pass.ledger.record_emitted(host, Kind::PropertySet);
            }
            pass.ledger.record_line(host, &delivery);
            pass.nominees.nominate_delivered(&mut pass.ledger, host, &delivery);
        }
    }
    Ok(())
}
