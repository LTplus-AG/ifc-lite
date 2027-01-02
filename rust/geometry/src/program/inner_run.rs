// SPDX-License-Identifier: MPL-2.0
//! The synchronous driver, and the element whose walk a program is.
use super::{program_error, Control, GeometryProgram, ProgramError};
use crate::{GeometryRouter, Result};
use ifc_lite_core::{DecodedEntity, EntityDecoder};

impl<'a> GeometryProgram<'a> {
    /// The element this program draws, for reports that name it. `None` for a
    /// single item or mapping: the walk that reached it knows the element.
    pub(super) fn owner(&self) -> Option<&'a DecodedEntity> {
        match &self.control {
            Control::Item(..) | Control::Cache(..) => None,
            Control::Mapping(control) => control.type_product(),
            Control::Product(control) => Some(control.element()),
            Control::Voids(control) => Some(control.host),
            Control::Layers(control) => Some(control.element()),
            Control::Styled(control) => Some(control.element()),
        }
    }

    /// Run every request, or the whole walk in place.
    pub(super) fn run(&mut self, router: &GeometryRouter, decoder: &mut EntityDecoder) -> Result<()> {
        // A walk no request was issued for runs in place, moving no ticket or reply per step.
        if self.pending.is_none() && self.sequence == 0 {
            let decoder_before = decoder.execution_identity();
            let (owner, line_cuts) = (self.owner(), router.pending_line_cuts());
            let direct = match &mut self.control {
                Control::Product(c) => Some(c.run(router, decoder)),
                Control::Voids(c) => Some(c.run(router, decoder)),
                Control::Layers(c) => Some(c.run(router, decoder)),
                Control::Styled(c) => Some(c.run(router, decoder)),
                _ => None,
            };
            router.name_line_cuts(line_cuts, owner);
            if let Some(result) = direct {
                result.map_err(program_error)?;
                if !decoder_before.same_instance(&decoder.execution_identity()) {
                    return Err(program_error(ProgramError::WrongOwner));
                }
                return Ok(());
            }
        }
        while let Some(request) = self.request().map_err(program_error)? {
            let reply = self.execute(request, router, decoder).map_err(program_error)?;
            self.accept(reply, router).map_err(|rejected| program_error(rejected.error))?;
        }
        Ok(())
    }
}
