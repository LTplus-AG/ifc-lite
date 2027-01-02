// SPDX-License-Identifier: MPL-2.0
//! Owned control frames. A suspended operand owns its host and remaining spine.
use super::bound::Bound;
use super::lost::Operand;
use super::chain::Chain;
use super::held::Held;
use crate::processors::boolean::solid_execution::SolidBooleanPlan;
use crate::processors::boolean::{BoundedPrismPlan, HalfSpacePlan};
use crate::processors::BooleanClippingProcessor;
use crate::{BoolOp, Mesh, Point3, Vector3};
use ifc_lite_core::{DecodedEntity, IfcType};
use rustc_hash::FxHashSet;

/// A meshed operand and whether its emptiness is explained: a loss already on
/// record, or nothing there as authored (#14799).
pub(crate) type Value = (Mesh, bool);

/// The left (FirstOperand) spine being descended.
pub(super) struct Walk {
    pub current: DecodedEntity,
    /// Nodes above `current`, outermost first.
    pub spine: Vec<DecodedEntity>,
    pub seen: FxHashSet<u32>,
    /// Shorter groups that still contain a cutter whose trial rejected this base.
    pub skip_batch_steps: usize,
    pub depth: u32,
    /// The failure log and the doubts before the spine.
    pub mark: usize,
    pub doubts: usize,
}

impl Walk {
    pub fn new(current: DecodedEntity, depth: u32, recorder: &BooleanClippingProcessor) -> Self {
        let (mark, doubts) = (recorder.failure_mark(), recorder.doubts());
        Self { current, depth, mark, doubts, spine: Vec::new(), seen: FxHashSet::default(), skip_batch_steps: 0 }
    }

    /// Start applying the spine to `base`. `batched` is true when it already
    /// carries a successfully batched cutter group, so a lone leftover node is
    /// not the true single-cutter shape (#3923).
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn steps(self, base: Operand, batched: bool) -> Steps {
        let everything = matches!(base, Operand::Everything);
        let ((mesh, empty_explained), bound, exact) = match base {
            Operand::Solid(value, bound, exact) => (value, bound, exact),
            Operand::Everything => ((Mesh::new(), true), Bound::ANYWHERE, 0),
        };
        Steps {
            solo_step: self.spine.len() == 1 && !batched,
            stepped: batched,
            nodes: self.spine,
            depth: self.depth,
            mark: self.mark,
            doubts: self.doubts,
            mesh,
            empty_explained,
            everything,
            bound,
            exact,
            chain: None,
            retained: None,
        }
    }
}

/// The spine nodes still to apply, innermost last (popped first).
pub(super) struct Steps {
    pub nodes: Vec<DecodedEntity>,
    pub depth: u32,
    /// The failure log before the spine, which a loss that takes `mesh` with
    /// it rewinds to (#14734).
    pub mark: usize,
    /// The doubts before the spine (#14799).
    pub doubts: usize,
    pub solo_step: bool,
    /// `mesh` came out of a step.
    pub stepped: bool,
    pub mesh: Mesh,
    pub empty_explained: bool,
    /// The spine so far is everything; `mesh` is empty and stands for nothing.
    pub everything: bool,
    /// What bounds the solid the file describes by the spine so far.
    pub bound: Bound,
    /// Per-axis bitmask (`1 << k`): set when `mesh` came straight from a leaf
    /// whose coordinates narrowed from `f64` to `f32` without rounding.
    pub exact: u8,
    /// The steps so far, while all of them were solid cuts from one base.
    pub chain: Option<Box<Chain>>,
    pub retained: Option<Box<crate::program::retained::LogicalRetainedValue>>,
}

impl Steps {
    /// Whether everything under the spine so far was read, and no step that left
    /// something can have lost a part of it.
    pub fn certain(&self, recorder: &BooleanClippingProcessor) -> bool {
        recorder.doubts() == self.doubts && !recorder.lost_since(self.mark)
    }

    /// Take one step's result. The flag follows the emptiness: a step that
    /// emptied the mesh explains it; a later emptying is new.
    pub fn accept(&mut self, (mesh, explained): Value) {
        self.empty_explained = mesh.is_empty() && (self.empty_explained || explained);
        self.mesh = mesh;
        self.stepped = true;
        self.exact = 0;
        self.chain = None;
    }
}

/// A half-space cutter's plane: point, normal and `AgreementFlag`.
pub(super) type CutPlane = (Point3<f64>, Vector3<f64>, bool);

/// One spine step's host and the remaining spine, suspended while its cutter
/// is admitted (source) or applied (numerical).
pub(super) struct Cut {
    pub steps: Steps,
    pub host: Mesh,
}

/// The batched polygonal chain: its base, cutters, and the prisms built so
/// far, in cutter order.
pub(super) struct Batch {
    pub walk: Walk,
    pub cutters: Vec<DecodedEntity>,
    /// The failure-log mark every deferral rewinds to.
    pub mark: usize,
    pub base: Mesh,
    /// What bounds the base, and so what its cutters leave.
    pub bound: Bound,
    pub prisms: Vec<Mesh>,
    /// The unit scale read by the latest cutter admission.
    pub length_unit_scale: f64,
}

pub(super) enum Frame {
    /// Enter a boolean node: charge, path-admit, depth-check, then walk it.
    Boolean(DecodedEntity, u32),
    RetainedMapping(Box<crate::program::mapping::MappingControl<'static>>),
    RetainedMappingReply { control: Box<crate::program::mapping::MappingControl<'static>>, reply: Box<crate::program::mapping::MappingReply> },
    RetainedReady { operation: Box<crate::program::retained::RetainedPlanOperation>, steps: Option<Box<Steps>> },
    RetainedAfterStep { steps: Box<Steps>, operator: BoolOp, host: Box<crate::program::retained::LogicalRetainedValue> },
    /// Enter an `IfcCsgSolid`; `guarded` admits its id to the operand path.
    Csg { entity: DecodedEntity, depth: u32, guarded: bool },
    /// Mesh one operand with the given operator attribution.
    Operand { entity: DecodedEntity, operator: BoolOp, depth: u32 },
    /// Leave the path scope opened by `enter_path`.
    ExitPath(u32),
    Walk(Walk),
    /// The spine's base operand is meshed.
    AfterBase(Walk),
    /// The base of a batched polygonal chain is meshed.
    AfterBatch { walk: Walk, cutters: Vec<DecodedEntity>, mark: usize },
    Steps(Steps),
    /// A solid second operand is meshed: read the late unit scale. `mark`:
    /// the failure log before that operand (#14734).
    AfterStep { steps: Steps, operator: BoolOp, host: Mesh, mark: usize },
    /// The solid/solid boolean over the meshed host and operand.
    Solid { steps: Steps, plan: SolidBooleanPlan, host: Mesh, second: Value, exact: u8 },
    /// The small cuts of a spine, until the others are made (`held.rs`): right below it, or at
    /// the bottom of the stack for an item that may leave some of them out.
    Held(Box<Held>),
    /// A DIFFERENCE by a plane half-space: the clip.
    HalfSpace { cut: Cut, plan: HalfSpacePlan },
    /// A polygonal-bounded cutter: does the host reach the removed side?
    Polygonal { cut: Cut, cutter: DecodedEntity, plane: CutPlane },
    /// Read the polygonal cutter's prism boundary.
    PolygonalPrism { cut: Cut, cutter: DecodedEntity, plane: CutPlane },
    /// Build the prism and subtract it, or fall back to the unbounded clip
    /// (`prism: None`: the boundary did not read).
    PolygonalCut { cut: Cut, plane: CutPlane, prism: Option<BoundedPrismPlan>, length_unit_scale: f64 },
    /// Admit the next batched cutter's plane and boundary.
    BatchLower(Batch),
    /// Build the admitted cutter's prism around the base.
    BatchBuild(Batch, CutPlane, BoundedPrismPlan),
    /// Every prism is built: one grouped subtract.
    BatchGroup(Batch),
    /// A deferred batch resumes the sequential spine at its next node.
    Defer(Walk),
}

impl Frame {
    /// A recursive operand continues on the stack rather than being meshed.
    pub(super) fn dispatches(entity: &DecodedEntity) -> bool {
        matches!(
            entity.ifc_type,
            IfcType::IfcCsgSolid | IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult
        )
    }

    /// Owned arithmetic over meshed operands: reads no source.
    pub(super) fn is_numerical(&self) -> bool {
        matches!(
            self,
            Self::RetainedReady { .. } | Self::Solid { .. } | Self::Held(_) | Self::HalfSpace { .. } | Self::Polygonal { .. } | Self::PolygonalCut { .. }
                | Self::BatchBuild(..) | Self::BatchGroup(_)
        )
    }

    /// The failure-log mark of a pending batched attempt, in whichever of its
    /// frames is on the stack.
    pub(super) fn batch_mark(&self) -> Option<usize> {
        match self {
            Self::AfterBatch { mark, .. } => Some(*mark),
            Self::BatchLower(batch) | Self::BatchBuild(batch, ..) | Self::BatchGroup(batch) => Some(batch.mark),
            _ => None,
        }
    }

    /// Pure control: settled after any step, reading no source.
    pub(super) fn is_control(&self) -> bool {
        match self {
            Self::Boolean(..) | Self::ExitPath(_) | Self::AfterBase(_) | Self::AfterBatch { .. } => true,
            Self::Operand { entity, .. } => Self::dispatches(entity),
            _ => false,
        }
    }
}
