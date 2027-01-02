/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact EXPRESS schema facts used on the parser worker hot path.
 *
 * Replaces static imports of the three full generated schema registries
 * (IFC2X3, IFC4, IFC4X3; ~487 KB) and `ifc-schema.ts` in `parser.worker.ts`
 * with the narrow per-entity answers columnar parsing actually asks:
 * known-entity membership, category ancestry (IfcRoot, spatial, element,
 * group), Representation slot presence at index 6, per-schema Description
 * slot, union LongName slot, and IFC4 root-attribute indices.
 *
 * Main-thread entry points register an optional live EXPRESS-registry
 * fallback via {@link registerLiveSchemaFallback} so runtime-registered
 * custom IFC4 classes stay visible without pulling the full registries into
 * `parser.worker.ts`. Pinned for 100% parity in `parser-worker-trim3-parity.test.ts`.
 */

import { schemaFromIdentifier } from './schema-family.js';

const FLAG_ROOT = 1;
const FLAG_SPATIAL = 2;
const FLAG_ELEMENT = 4;
const FLAG_GROUP = 8;
const FLAG_REP6 = 16;

export interface LiveSchemaFallback {
  isKnownType(type: string): boolean;
  getInheritanceChain(type: string): readonly string[];
  getAttributeNames(type: string): readonly string[];
  getAttributeNamesAcrossSchemas(type: string): readonly string[];
  resolveAttributeNamesForSchema(type: string, schema: string | undefined): readonly string[] | undefined;
}

let liveSchemaFallback: LiveSchemaFallback | null = null;

/** Register a live EXPRESS-registry fallback for main-thread consumers (never called by `parser.worker.ts`). */
export function registerLiveSchemaFallback(fallback: LiveSchemaFallback | null): void {
  liveSchemaFallback = fallback;
}

const SPATIAL_ROOTS: ReadonlySet<string> = new Set([
  'IFCPROJECT', 'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCSPACE',
  'IFCFACILITY', 'IFCFACILITYPART', 'IFCBRIDGE', 'IFCBRIDGEPART',
  'IFCROAD', 'IFCROADPART', 'IFCRAILWAY', 'IFCRAILWAYPART', 'IFCMARINEFACILITY',
]);

const ELEMENT_ROOTS: ReadonlySet<string> = new Set([
  'IFCELEMENT', 'IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCDOOR', 'IFCWINDOW', 'IFCSLAB',
  'IFCCOLUMN', 'IFCBEAM', 'IFCROOF', 'IFCSTAIR', 'IFCSTAIRFLIGHT', 'IFCRAILING',
  'IFCRAMP', 'IFCRAMPFLIGHT', 'IFCPLATE', 'IFCMEMBER', 'IFCCURTAINWALL', 'IFCFOOTING',
  'IFCPILE', 'IFCBUILDINGELEMENTPROXY', 'IFCFURNISHINGELEMENT', 'IFCFLOWSEGMENT',
  'IFCFLOWTERMINAL', 'IFCFLOWCONTROLLER', 'IFCFLOWFITTING', 'IFCSPACE',
  'IFCOPENINGELEMENT', 'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCCOVERING',
]);

/** Same alias map as `ENTITY_NAME_ALIASES` in `ifc-schema.ts` (draft IFC4.3 stratum leaves). */
const ENTITY_ALIASES: Readonly<Record<string, string>> = {
  IFCSOLIDSTRATUM: 'IFCGEOTECHNICALSTRATUM',
  IFCVOIDSTRATUM: 'IFCGEOTECHNICALSTRATUM',
  IFCWATERSTRATUM: 'IFCGEOTECHNICALSTRATUM',
};

/** Description attribute index by schema family: [default, IFC2X3, IFC4, IFC4X3]. */
const DESC_TUPLES: readonly (readonly [number, number, number, number])[] = [
  [-1, -1, -1, -1],
  [1, -1, 1, 1],
  [1, 1, 1, -1],
  [1, 1, 1, 1],
  [1, 2, 1, 1],
  [1, 3, 1, 1],
  [2, -1, 2, 2],
  [2, 0, 2, 2],
  [2, 2, 2, 2],
  [3, -1, 3, 3],
  [3, 3, 3, 3],
  [4, -1, 4, 4],
  [4, 4, 4, 4],
  [5, -1, 5, 5],
];

/** IFC4 root-attribute index tuples: [GlobalId, Name, Description, ObjectType, Tag, LongName]. */
const IFC4_ROOT_TUPLES: readonly (readonly [number, number, number, number, number, number])[] = [
  [-1, -1, -1, -1, -1, -1],
  [-1, -1, 1, -1, -1, -1],
  [-1, -1, 2, -1, -1, -1],
  [-1, 0, -1, -1, -1, -1],
  [-1, 0, 1, -1, -1, -1],
  [-1, 0, 5, -1, -1, -1],
  [-1, 1, 2, -1, -1, -1],
  [-1, 2, -1, -1, -1, -1],
  [-1, 2, 3, -1, -1, -1],
  [-1, 2, 4, -1, -1, -1],
  [-1, 3, -1, -1, -1, -1],
  [-1, 3, 4, -1, -1, -1],
  [0, 2, 3, -1, -1, -1],
  [0, 2, 3, -1, 7, -1],
  [0, 2, 3, -1, 7, 10],
  [0, 2, 3, 4, -1, -1],
  [0, 2, 3, 4, -1, 5],
  [0, 2, 3, 4, -1, 6],
  [0, 2, 3, 4, -1, 7],
  [0, 2, 3, 4, 7, -1],
  [0, 2, 3, 4, 8, -1],
];

/** Union `LongName` attribute index for every entity across IFC2X3/IFC4/IFC4X3 that declares one. */
const LONG_NAME_SLOTS: ReadonlyMap<string, number> = new Map([
  ['IFCBRIDGE', 7],
  ['IFCBRIDGEPART', 7],
  ['IFCBUILDING', 7],
  ['IFCBUILDINGSTOREY', 7],
  ['IFCBUILDINGSYSTEM', 6],
  ['IFCBUILTSYSTEM', 6],
  ['IFCCONTEXT', 5],
  ['IFCDISTRIBUTIONCIRCUIT', 5],
  ['IFCDISTRIBUTIONSYSTEM', 5],
  ['IFCEXTERNALSPATIALELEMENT', 7],
  ['IFCEXTERNALSPATIALSTRUCTUREELEMENT', 7],
  ['IFCFACILITY', 7],
  ['IFCFACILITYPART', 7],
  ['IFCFACILITYPARTCOMMON', 7],
  ['IFCMARINEFACILITY', 7],
  ['IFCMARINEPART', 7],
  ['IFCPROJECT', 5],
  ['IFCPROJECTLIBRARY', 5],
  ['IFCRAILWAY', 7],
  ['IFCRAILWAYPART', 7],
  ['IFCROAD', 7],
  ['IFCROADPART', 7],
  ['IFCSITE', 7],
  ['IFCSPACE', 7],
  ['IFCSPACETYPE', 10],
  ['IFCSPATIALELEMENT', 7],
  ['IFCSPATIALSTRUCTUREELEMENT', 7],
  ['IFCSPATIALZONE', 7],
  ['IFCSPATIALZONETYPE', 10],
  ['IFCZONE', 5],
]);

/** Compact [flags, descTupleIdx, ifc4TupleIdx, commaSeparatedPascalNamesWithoutIfcPrefix] across IFC2X3/IFC4/IFC4X3. */
const PACKED_ENTITY_GROUPS: ReadonlyArray<readonly [number, number, number, string]> = [
  [0, 0, -1, '2DCompositeCurve,AlignmentCantSegment,AlignmentHorizontalSegment,AlignmentParameterSegment,AlignmentVerticalSegment,AngularDimension,AnnotationCurveOccurrence,AnnotationFillAreaOccurrence,AnnotationOccurrence,AnnotationSurface,AnnotationSurfaceOccurrence,AnnotationSymbolOccurrence,AnnotationTextOccurrence,ApprovalActorRelationship,ApprovalPropertyRelationship,Axis2PlacementLinear,BezierCurve,BoundedCurve,BoundedSurface,CalendarDate,CartesianPointList,ClassificationItem,ClassificationItemRelationship,ClassificationNotation,ClassificationNotationFacet,Clothoid,ConnectionGeometry,ConnectionPortGeometry,ConstraintClassificationRelationship,CoordinatedUniversalTimeOffset,CosineSpiral,CraneRailAShapeProfileDef,CraneRailFShapeProfileDef,Curve,CurveSegment,DateAndTime,DefinedSymbol,DiameterDimension,DimensionCurve,DimensionCurveDirectedCallout,DimensionCurveTerminator,DirectrixCurveSweptAreaSolid,DirectrixDerivedReferenceSweptAreaSolid,DocumentElectronicFormat,DraughtingCallout,DraughtingPreDefinedTextFont,ExternalInformation,ExternallyDefinedSymbol,FillAreaStyleTileSymbolWithStyle,FuelProperties,GeneralMaterialProperties,GeneralProfileProperties,GeometricRepresentationItem,GradientCurve,HygroscopicMaterialProperties,IndexedPolygonalTextureMap,LinearDimension,LinearPlacement,LocalTime,Loop,MapConversionScaled,MaterialDefinition,MaterialUsageDefinition,MechanicalConcreteMaterialProperties,MechanicalMaterialProperties,MechanicalSteelMaterialProperties,ObjectPlacement,OffsetCurve,OffsetCurveByDistances,OneDirectionRepeatFactor,OpenCrossProfileDef,OpticalMaterialProperties,Point,PointByDistanceExpression,PolynomialCurve,PreDefinedDimensionSymbol,PreDefinedPointMarkerSymbol,PreDefinedProperties,PreDefinedSymbol,PreDefinedTerminatorSymbol,PresentationItem,ProductsOfCombustionProperties,ProjectionCurve,PropertyAbstraction,RadiusDimension,RationalBezierCurve,Relaxation,RepresentationItem,RibPlateProfileProperties,RigidOperation,SecondOrderPolynomialSpiral,SectionedSolid,SectionedSolidHorizontal,SectionedSurface,Segment,SegmentedReferenceCurve,SeventhOrderPolynomialSpiral,SineSpiral,SolidModel,Spiral,StructuralProfileProperties,StructuralSteelProfileProperties,StructuredDimensionCallout,Surface,SymbolStyle,TerminatorSymbol,TessellatedItem,TextStyleWithBoxCharacteristics,TextureCoordinateIndices,TextureCoordinateIndicesWithVoids,ThermalMaterialProperties,ThirdOrderPolynomialSpiral,TimeSeriesReferenceRelationship,TopologicalRepresentationItem,TriangulatedIrregularNetwork,TwoDirectionRepeatFactor,Vertex,VertexBasedTextureMap,WaterProperties,WellKnownText'],
  [0, 0, 0, 'AdvancedBrep,AdvancedBrepWithVoids,AdvancedFace,AnnotationFillArea,Application,ArbitraryClosedProfileDef,ArbitraryOpenProfileDef,ArbitraryProfileDefWithVoids,AsymmetricIShapeProfileDef,Axis1Placement,Axis2Placement2D,Axis2Placement3D,BlobTexture,Block,BooleanClippingResult,BooleanResult,BoundaryCurve,BoundingBox,BoxedHalfSpace,BSplineCurve,BSplineCurveWithKnots,BSplineSurface,BSplineSurfaceWithKnots,CartesianPoint,CartesianPointList2D,CartesianPointList3D,CartesianTransformationOperator,CartesianTransformationOperator2D,CartesianTransformationOperator2DnonUniform,CartesianTransformationOperator3D,CartesianTransformationOperator3DnonUniform,CenterLineProfileDef,Circle,CircleHollowProfileDef,CircleProfileDef,ClosedShell,ColourRgbList,CompositeCurve,CompositeCurveOnSurface,CompositeCurveSegment,CompositeProfileDef,Conic,ConnectedFaceSet,ConnectionCurveGeometry,ConnectionPointEccentricity,ConnectionPointGeometry,ConnectionSurfaceGeometry,ConnectionVolumeGeometry,CoordinateOperation,CsgPrimitive3D,CsgSolid,CShapeProfileDef,CurveBoundedPlane,CurveBoundedSurface,CurveStyleFontPattern,CylindricalSurface,DerivedProfileDef,DerivedUnit,DerivedUnitElement,DimensionalExponents,Direction,Edge,EdgeCurve,EdgeLoop,ElementarySurface,Ellipse,EllipseProfileDef,ExtrudedAreaSolid,ExtrudedAreaSolidTapered,Face,FaceBasedSurfaceModel,FaceBound,FaceOuterBound,FaceSurface,FacetedBrep,FacetedBrepWithVoids,FillAreaStyleHatching,FillAreaStyleTiles,FixedReferenceSweptAreaSolid,GeometricCurveSet,GeometricRepresentationContext,GeometricRepresentationSubContext,GeometricSet,GridAxis,GridPlacement,HalfSpaceSolid,ImageTexture,IndexedColourMap,IndexedPolyCurve,IndexedPolygonalFace,IndexedPolygonalFaceWithVoids,IndexedTextureMap,IndexedTriangleTextureMap,IntersectionCurve,IrregularTimeSeriesValue,IShapeProfileDef,LightDistributionData,LightIntensityDistribution,Line,LocalPlacement,LShapeProfileDef,ManifoldSolidBrep,MapConversion,MappedItem,MaterialClassificationRelationship,MaterialLayerSetUsage,MaterialList,MaterialProfileSetUsage,MaterialProfileSetUsageTapering,MeasureWithUnit,MirroredProfileDef,MonetaryUnit,NamedUnit,OffsetCurve2D,OffsetCurve3D,OpenShell,OrientedEdge,OuterBoundaryCurve,OwnerHistory,ParameterizedProfileDef,Path,Pcurve,Person,PersonAndOrganization,PixelTexture,Placement,PlanarBox,PlanarExtent,Plane,PointOnCurve,PointOnSurface,PolygonalBoundedHalfSpace,PolygonalFaceSet,Polyline,PolyLoop,PresentationStyleAssignment,ProfileDef,RationalBSplineCurveWithKnots,RationalBSplineSurfaceWithKnots,RectangleHollowProfileDef,RectangleProfileDef,RectangularPyramid,RectangularTrimmedSurface,RecurrencePattern,Reference,ReinforcementBarProperties,ReparametrisedCompositeCurveSegment,Representation,RepresentationContext,RepresentationMap,RevolvedAreaSolid,RevolvedAreaSolidTapered,RightCircularCone,RightCircularCylinder,RoundedRectangleProfileDef,SeamCurve,SectionedSpine,SectionProperties,SectionReinforcementProperties,ShapeModel,ShapeRepresentation,ShellBasedSurfaceModel,Sphere,SphericalSurface,StyledRepresentation,StyleModel,Subedge,SurfaceCurve,SurfaceCurveSweptAreaSolid,SurfaceOfLinearExtrusion,SurfaceOfRevolution,SurfaceStyleLighting,SurfaceStyleRefraction,SurfaceStyleRendering,SurfaceStyleShading,SurfaceStyleWithTextures,SurfaceTexture,SweptAreaSolid,SweptDiskSolid,SweptDiskSolidPolygonal,SweptSurface,TableRow,TessellatedFaceSet,TextLiteral,TextLiteralWithExtent,TextStyleForDefinedFont,TextStyleTextModel,TextureCoordinate,TextureCoordinateGenerator,TextureMap,TextureVertex,TextureVertexList,TimePeriod,TimeSeriesValue,TopologyRepresentation,ToroidalSurface,TrapeziumProfileDef,TriangulatedFaceSet,TrimmedCurve,TShapeProfileDef,UnitAssignment,UShapeProfileDef,Vector,VertexLoop,VertexPoint,VirtualGridIntersection,ZShapeProfileDef'],
  [0, 0, 3, 'BoundaryCondition,BoundaryEdgeCondition,BoundaryFaceCondition,BoundaryNodeCondition,BoundaryNodeConditionWarping,ColourRgb,ColourSpecification,CurveStyle,CurveStyleFont,CurveStyleFontAndScaling,DraughtingPreDefinedColour,DraughtingPreDefinedCurveFont,EventTime,FailureConnectionCondition,FillAreaStyle,LagTime,LightSource,LightSourceAmbient,LightSourceDirectional,LightSourceGoniometric,LightSourcePositional,LightSourceSpot,PreDefinedColour,PreDefinedCurveFont,PreDefinedItem,PreDefinedTextFont,PresentationStyle,PropertyEnumeration,ResourceTime,SchedulingTime,SlippageConnectionCondition,StructuralConnectionCondition,StructuralLoad,StructuralLoadConfiguration,StructuralLoadLinearForce,StructuralLoadOrResult,StructuralLoadPlanarForce,StructuralLoadSingleDisplacement,StructuralLoadSingleDisplacementDistortion,StructuralLoadSingleForce,StructuralLoadSingleForceWarping,StructuralLoadStatic,StructuralLoadTemperature,SurfaceReinforcementArea,SurfaceStyle,Table,TaskTime,TaskTimeRecurring,TextStyle,TextStyleFontModel,WorkTime'],
  [0, 0, 7, 'ContextDependentUnit,ConversionBasedUnit,ConversionBasedUnitWithOffset,ExternallyDefinedHatchStyle,ExternallyDefinedSurfaceStyle,ExternallyDefinedTextFont,ExternalReference,StyledItem'],
  [0, 0, 10, 'SIUnit'],
  [0, 1, 4, 'CurrencyRelationship,DocumentInformationRelationship,Material,MaterialProperties,ProfileProperties'],
  [0, 2, 4, 'ComplexProperty,Property,PropertyBoundedValue,PropertyEnumeratedValue,PropertyListValue,PropertyReferenceValue,PropertySingleValue,PropertyTableValue,SimpleProperty'],
  [0, 3, -1, 'ConstraintAggregationRelationship,ConstraintRelationship,DimensionCalloutRelationship,DimensionPair,DraughtingCalloutRelationship,EnvironmentalImpactValue,GeographicCRS,QuantityNumber'],
  [0, 3, 1, 'Address,PostalAddress,TelecomAddress'],
  [0, 3, 4, 'AppliedValue,Constraint,CoordinateReferenceSystem,CostValue,ExtendedProperties,ExternalReferenceRelationship,IrregularTimeSeries,MaterialConstituent,MaterialConstituentSet,MaterialDefinitionRepresentation,MaterialProfile,MaterialProfileSet,MaterialProfileWithOffsets,MaterialRelationship,Metric,Objective,OrganizationRelationship,PhysicalComplexQuantity,PhysicalQuantity,PhysicalSimpleQuantity,PresentationLayerAssignment,PresentationLayerWithStyle,ProductDefinitionShape,ProductRepresentation,ProjectedCRS,QuantityArea,QuantityCount,QuantityLength,QuantityTime,QuantityVolume,QuantityWeight,RegularTimeSeries,ResourceApprovalRelationship,ResourceConstraintRelationship,ResourceLevelRelationship,TimeSeries'],
  [0, 4, 4, 'ApprovalRelationship'],
  [0, 5, 4, 'PropertyDependencyRelationship'],
  [0, 6, 2, 'MaterialLayerSet'],
  [0, 7, 6, 'Approval'],
  [0, 8, -1, 'ExtendedMaterialProperties'],
  [0, 8, 2, 'ActorRole'],
  [0, 8, 6, 'DocumentInformation,Organization,ShapeAspect,TableColumn'],
  [0, 9, 8, 'DocumentReference,LibraryReference'],
  [0, 10, -1, 'PropertyConstraintRelationship,ReferencesValueDocument'],
  [0, 11, 9, 'ClassificationReference'],
  [0, 11, 11, 'Classification,MaterialLayer'],
  [0, 12, -1, 'AppliedValueRelationship'],
  [0, 12, 11, 'MaterialLayerWithOffsets'],
  [0, 13, 5, 'LibraryInformation'],
  [1, 10, -1, 'BearingType,BuiltElementType,CaissonFoundationType,ConditionCriterion,ConveyorSegmentType,CourseType,DeepFoundationType,DistributionBoardType,ElectricalBaseProperties,ElectricFlowTreatmentDeviceType,ElectricHeaterType,EnergyProperties,EquipmentStandard,FluidFlowProperties,FurnitureStandard,GasTerminalType,ImpactProtectionDeviceType,KerbType,LiquidTerminalType,MobileTelecommunicationsApplianceType,MooringDeviceType,Move,NavigationElementType,OrderAction,PavementType,ProjectOrderRecord,RailType,RelAdheresToElement,RelAssignsTasks,RelAssignsToProjectOrder,RelAssociatesAppliedValue,RelAssociatesProfileDef,RelAssociatesProfileProperties,RelConnectsStructuralElement,RelInteractionRequirements,RelOccupiesSpaces,RelOverridesProperties,RelPositions,RelSchedulesCostItems,ScheduleTimeControl,ServiceLife,ServiceLifeFactor,SignalType,SignType,SoundProperties,SoundValue,SpaceProgram,SpaceThermalLoadProperties,TendonConduitType,TimeSeriesSchedule,TrackElementType,TransportationDeviceType,VehicleType,VibrationDamperType'],
  [1, 10, 12, 'ComplexPropertyTemplate,ConstructionEquipmentResourceType,ConstructionMaterialResourceType,ConstructionProductResourceType,ConstructionResourceType,CrewResourceType,DoorLiningProperties,DoorPanelProperties,ElementQuantity,EventType,LaborResourceType,ObjectDefinition,PermeableCoveringProperties,PreDefinedPropertySet,ProcedureType,PropertyDefinition,PropertySet,PropertySetDefinition,PropertySetTemplate,PropertyTemplate,PropertyTemplateDefinition,QuantitySet,ReinforcementDefinitionProperties,RelAggregates,RelAssigns,RelAssignsToActor,RelAssignsToControl,RelAssignsToGroup,RelAssignsToGroupByFactor,RelAssignsToProcess,RelAssignsToProduct,RelAssignsToResource,RelAssociates,RelAssociatesApproval,RelAssociatesClassification,RelAssociatesConstraint,RelAssociatesDocument,RelAssociatesLibrary,RelAssociatesMaterial,Relationship,RelConnects,RelConnectsElements,RelConnectsPathElements,RelConnectsPorts,RelConnectsPortToElement,RelConnectsStructuralActivity,RelConnectsStructuralMember,RelConnectsWithEccentricity,RelConnectsWithRealizingElements,RelContainedInSpatialStructure,RelCoversBldgElements,RelCoversSpaces,RelDeclares,RelDecomposes,RelDefines,RelDefinesByObject,RelDefinesByProperties,RelDefinesByTemplate,RelDefinesByType,RelFillsElement,RelFlowControlElements,RelInterferesElements,RelNests,RelProjectsElement,RelReferencedInSpatialStructure,RelSequence,RelServicesBuildings,RelSpaceBoundary,RelSpaceBoundary1stLevel,RelSpaceBoundary2ndLevel,RelVoidsElement,Root,SimplePropertyTemplate,SubContractResourceType,TaskType,TypeObject,TypeProcess,TypeResource,WindowLiningProperties,WindowPanelProperties'],
  [1, 10, 13, 'ActuatorType,AirTerminalBoxType,AirTerminalType,AirToAirHeatRecoveryType,AlarmType,AudioVisualApplianceType,BeamType,BoilerType,BuildingElementPartType,BuildingElementProxyType,BuildingElementType,BurnerType,CableCarrierFittingType,CableCarrierSegmentType,CableFittingType,CableSegmentType,ChillerType,ChimneyType,CivilElementType,CoilType,ColumnType,CommunicationsApplianceType,CompressorType,CondenserType,ControllerType,CooledBeamType,CoolingTowerType,CoveringType,CurtainWallType,DamperType,DiscreteAccessoryType,DistributionChamberElementType,DistributionControlElementType,DistributionElementType,DistributionFlowElementType,DoorStyle,DoorType,DuctFittingType,DuctSegmentType,DuctSilencerType,ElectricApplianceType,ElectricDistributionBoardType,ElectricFlowStorageDeviceType,ElectricGeneratorType,ElectricMotorType,ElectricTimeControlType,ElementAssemblyType,ElementComponentType,ElementType,EnergyConversionDeviceType,EngineType,EvaporativeCoolerType,EvaporatorType,FanType,FastenerType,FilterType,FireSuppressionTerminalType,FlowControllerType,FlowFittingType,FlowInstrumentType,FlowMeterType,FlowMovingDeviceType,FlowSegmentType,FlowStorageDeviceType,FlowTerminalType,FlowTreatmentDeviceType,FootingType,FurnishingElementType,FurnitureType,GeographicElementType,HeatExchangerType,HumidifierType,InterceptorType,JunctionBoxType,LampType,LightFixtureType,MechanicalFastenerType,MedicalDeviceType,MemberType,MotorConnectionType,OutletType,PileType,PipeFittingType,PipeSegmentType,PlateType,ProtectiveDeviceTrippingUnitType,ProtectiveDeviceType,PumpType,RailingType,RampFlightType,RampType,ReinforcingBarType,ReinforcingElementType,ReinforcingMeshType,RoofType,SanitaryTerminalType,SensorType,ShadingDeviceType,SlabType,SolarDeviceType,SpaceHeaterType,SpatialElementType,SpatialStructureElementType,StackTerminalType,StairFlightType,StairType,SwitchingDeviceType,SystemFurnitureElementType,TankType,TendonAnchorType,TendonType,TransformerType,TransportElementType,TubeBundleType,TypeProduct,UnitaryControlElementType,UnitaryEquipmentType,ValveType,VibrationIsolatorType,WallType,WasteTerminalType,WindowStyle,WindowType'],
  [1, 10, 14, 'SpaceType,SpatialZoneType'],
  [1, 10, 15, 'ActionRequest,Actor,ConstructionEquipmentResource,ConstructionMaterialResource,ConstructionProductResource,ConstructionResource,Control,CostItem,CostSchedule,CrewResource,Event,LaborResource,Object,Occupant,PerformanceHistory,Permit,Procedure,Process,ProjectOrder,Resource,SubContractResource,Task,WorkCalendar,WorkControl,WorkPlan,WorkSchedule'],
  [1, 10, 16, 'Context,ProjectLibrary'],
  [3, 10, 16, 'Project'],
  [9, 10, -1, 'BuiltSystem,Condition,ElectricalCircuit'],
  [9, 10, 15, 'Asset,Group,Inventory,StructuralAnalysisModel,StructuralLoadCase,StructuralLoadGroup,StructuralResultGroup,System'],
  [9, 10, 16, 'DistributionCircuit,DistributionSystem,Zone'],
  [9, 10, 17, 'BuildingSystem'],
  [17, 10, -1, 'Alignment,AlignmentCant,AlignmentHorizontal,AlignmentSegment,AlignmentVertical,LinearElement,LinearPositioningElement,PositioningElement,Referent,StructuralLinearActionVarying,StructuralPlanarActionVarying'],
  [17, 10, 15, 'Annotation,DistributionPort,Grid,Port,Product,StructuralAction,StructuralActivity,StructuralConnection,StructuralCurveAction,StructuralCurveConnection,StructuralCurveMember,StructuralCurveMemberVarying,StructuralCurveReaction,StructuralItem,StructuralLinearAction,StructuralMember,StructuralPlanarAction,StructuralPointAction,StructuralPointConnection,StructuralPointReaction,StructuralReaction,StructuralSurfaceAction,StructuralSurfaceConnection,StructuralSurfaceMember,StructuralSurfaceMemberVarying,StructuralSurfaceReaction'],
  [17, 10, 18, 'ExternalSpatialElement,ExternalSpatialStructureElement,SpatialElement,SpatialStructureElement,SpatialZone'],
  [17, 10, 20, 'Proxy'],
  [19, 10, -1, 'Bridge,BridgePart,Facility,FacilityPart,FacilityPartCommon,MarineFacility,MarinePart,Railway,RailwayPart,Road,RoadPart'],
  [21, 10, -1, 'Bearing,Borehole,BuildingElementComponent,BuiltElement,CaissonFoundation,ChamferEdgeFeature,ConveyorSegment,Course,DeepFoundation,DistributionBoard,EarthworksCut,EarthworksElement,EarthworksFill,EdgeFeature,ElectricalElement,ElectricDistributionPoint,ElectricFlowTreatmentDevice,EquipmentElement,Geomodel,Geoslice,GeotechnicalAssembly,GeotechnicalElement,GeotechnicalStratum,ImpactProtectionDevice,Kerb,LiquidTerminal,MobileTelecommunicationsAppliance,MooringDevice,NavigationElement,Pavement,Rail,ReinforcedSoil,RoundedEdgeFeature,Sign,Signal,TendonConduit,TrackElement,TransportationDevice,Vehicle,VibrationDamper'],
  [21, 10, 19, 'Actuator,AirTerminal,AirTerminalBox,AirToAirHeatRecovery,Alarm,AudioVisualAppliance,Beam,BeamStandardCase,Boiler,BuildingElement,BuildingElementPart,BuildingElementProxy,Burner,CableCarrierFitting,CableCarrierSegment,CableFitting,CableSegment,Chiller,Chimney,CivilElement,Coil,Column,ColumnStandardCase,CommunicationsAppliance,Compressor,Condenser,Controller,CooledBeam,CoolingTower,Covering,CurtainWall,Damper,DiscreteAccessory,DistributionChamberElement,DistributionControlElement,DistributionElement,DistributionFlowElement,Door,DoorStandardCase,DuctFitting,DuctSegment,DuctSilencer,ElectricAppliance,ElectricDistributionBoard,ElectricFlowStorageDevice,ElectricGenerator,ElectricMotor,ElectricTimeControl,Element,ElementAssembly,ElementComponent,EnergyConversionDevice,Engine,EvaporativeCooler,Evaporator,Fan,Fastener,FeatureElement,FeatureElementAddition,FeatureElementSubtraction,Filter,FireSuppressionTerminal,FlowController,FlowFitting,FlowInstrument,FlowMeter,FlowMovingDevice,FlowSegment,FlowStorageDevice,FlowTerminal,FlowTreatmentDevice,Footing,FurnishingElement,Furniture,GeographicElement,HeatExchanger,Humidifier,Interceptor,JunctionBox,Lamp,LightFixture,MechanicalFastener,MedicalDevice,Member,MemberStandardCase,MotorConnection,OpeningElement,OpeningStandardCase,Outlet,Pile,PipeFitting,PipeSegment,Plate,PlateStandardCase,ProjectionElement,ProtectiveDevice,ProtectiveDeviceTrippingUnit,Pump,Railing,Ramp,RampFlight,ReinforcingBar,ReinforcingElement,ReinforcingMesh,Roof,SanitaryTerminal,Sensor,ShadingDevice,Slab,SlabElementedCase,SlabStandardCase,SolarDevice,SpaceHeater,StackTerminal,Stair,StairFlight,SurfaceFeature,SwitchingDevice,SystemFurnitureElement,Tank,Tendon,TendonAnchor,Transformer,TransportElement,TubeBundle,UnitaryControlElement,UnitaryEquipment,Valve,VibrationIsolator,VirtualElement,VoidingFeature,Wall,WallElementedCase,WallStandardCase,WasteTerminal,Window,WindowStandardCase'],
  [23, 10, 18, 'Building,BuildingStorey,Site,Space'],
];

interface EntityFactTables {
  byUpper: Map<string, number>;
  byCanonical: Map<string, number>;
}

let entityFactTables: EntityFactTables | undefined;

function getEntityFactTables(): EntityFactTables {
  if (entityFactTables === undefined) {
    const byUpper = new Map<string, number>();
    const byCanonical = new Map<string, number>();
    for (const [flags, descIdx, ifc4Idx, names] of PACKED_ENTITY_GROUPS) {
      const packed = flags | (descIdx << 6) | ((ifc4Idx + 1) << 11);
      for (const suffix of names.split(',')) {
        byUpper.set('IFC' + suffix.toUpperCase(), packed);
        byCanonical.set('Ifc' + suffix, packed);
      }
    }
    entityFactTables = { byUpper, byCanonical };
  }
  return entityFactTables;
}

function lookupAliased(typeUpper: string): number | undefined {
  const { byUpper } = getEntityFactTables();
  const direct = byUpper.get(typeUpper);
  if (direct !== undefined) return direct;
  return Object.hasOwn(ENTITY_ALIASES, typeUpper) ? byUpper.get(ENTITY_ALIASES[typeUpper]) : undefined;
}

function isIfcPascalPrefix(name: string): boolean {
  return name.startsWith('Ifc') && name.length > 3 && name[3] >= 'A' && name[3] <= 'Z';
}

/** True when `type` is a real EXPRESS entity class in any bundled schema (matches `isKnownType`). */
export function isKnownEntityType(type: string): boolean {
  if (getEntityFactTables().byUpper.has(type.toUpperCase())) return true;
  return liveSchemaFallback !== null && liveSchemaFallback.isKnownType(type);
}

/** True when `type` (or its alias supertype) inherits from `IfcRoot`. */
export function isRootDescendantType(type: string): boolean {
  const packed = lookupAliased(type.toUpperCase());
  if (packed !== undefined) return (packed & FLAG_ROOT) !== 0;
  return liveSchemaFallback !== null
    && liveSchemaFallback.getInheritanceChain(type).some((ancestor) => ancestor.toUpperCase() === 'IFCROOT');
}

/** True when `type` inherits from any spatial structure root in `SPATIAL_TYPES`. */
export function isSpatialEntityType(type: string): boolean {
  const packed = lookupAliased(type.toUpperCase());
  if (packed !== undefined) return (packed & FLAG_SPATIAL) !== 0;
  return liveSchemaFallback !== null
    && liveSchemaFallback.getInheritanceChain(type).some((ancestor) => SPATIAL_ROOTS.has(ancestor.toUpperCase()));
}

/** True when `type` inherits from `IfcElement` or any type in `GEOMETRY_TYPES`. */
export function isElementEntityType(type: string): boolean {
  const packed = lookupAliased(type.toUpperCase());
  if (packed !== undefined) return (packed & FLAG_ELEMENT) !== 0;
  return liveSchemaFallback !== null
    && liveSchemaFallback.getInheritanceChain(type).some((ancestor) => ELEMENT_ROOTS.has(ancestor.toUpperCase()));
}

/** True when `type` inherits from `IfcGroup`. */
export function isGroupEntityType(type: string): boolean {
  const packed = lookupAliased(type.toUpperCase());
  if (packed !== undefined) return (packed & FLAG_GROUP) !== 0;
  return liveSchemaFallback !== null
    && liveSchemaFallback.getInheritanceChain(type).some((ancestor) => ancestor.toUpperCase() === 'IFCGROUP');
}

/** True when `getAttributeNamesAcrossSchemas(type)[6] === "Representation"`. */
export function hasRepresentationSlotAt6(type: string): boolean {
  const packed = lookupAliased(type.toUpperCase());
  if (packed !== undefined) return (packed & FLAG_REP6) !== 0;
  return liveSchemaFallback !== null
    && liveSchemaFallback.getAttributeNamesAcrossSchemas(type)[6] === 'Representation';
}

/** Index of `LongName` in `getAttributeNamesAcrossSchemas(type)`, or -1 when absent. */
export function getLongNameAttributeIndex(type: string): number {
  const upper = type.toUpperCase();
  const direct = LONG_NAME_SLOTS.get(upper);
  if (direct !== undefined) return direct;
  if (Object.hasOwn(ENTITY_ALIASES, upper)) return LONG_NAME_SLOTS.get(ENTITY_ALIASES[upper]) ?? -1;
  if (getEntityFactTables().byUpper.has(upper)) return -1;
  return liveSchemaFallback !== null ? liveSchemaFallback.getAttributeNamesAcrossSchemas(type).indexOf('LongName') : -1;
}

/** Matches `resolveAttributeNamesForSchema(type, schema)?.indexOf("Description") ?? 3`. */
export function getDescriptionAttributeIndex(type: string, schema: string | undefined): number {
  const packed = lookupAliased(type.toUpperCase());
  if (packed === undefined) {
    if (liveSchemaFallback !== null) {
      const names = liveSchemaFallback.resolveAttributeNamesForSchema(type, schema);
      if (names !== undefined) return names.indexOf('Description');
    }
    return 3;
  }
  const tuple = DESC_TUPLES[(packed >> 6) & 31];
  const family = schema === undefined ? undefined : schemaFromIdentifier(schema);
  if (family === 'IFC2X3') return tuple[1];
  if (family === 'IFC4') return tuple[2];
  if (family === 'IFC4X3') return tuple[3];
  return tuple[0];
}

const NON_OBJECT_IFC2X3_ROOTS: ReadonlySet<string> = new Set([
  'IFCELECTRICALBASEPROPERTIES',
  'IFCENERGYPROPERTIES',
  'IFCFLUIDFLOWPROPERTIES',
  'IFCSERVICELIFEFACTOR',
  'IFCSOUNDPROPERTIES',
  'IFCSOUNDVALUE',
  'IFCSPACETHERMALLOADPROPERTIES',
]);

/** ObjectType slot for a class, or -1 when the class does not declare ObjectType.
 *  Unknown vendor classes keep the IfcObject fallback at index 4. */
export function getObjectTypeAttributeIndex(type: string): number {
  const { tuple } = lookupIfc4RootAttrTuple(type);
  if (tuple !== undefined) return tuple[3];
  const upper = type.toUpperCase();
  const packed = lookupAliased(upper);
  if (packed !== undefined) {
    if ((packed & FLAG_ROOT) === 0) return -1;
    if (upper.startsWith('IFCREL') || upper.endsWith('TYPE') || NON_OBJECT_IFC2X3_ROOTS.has(upper)) return -1;
  }
  return 4;
}

export interface Ifc4RootAttrLookup {
  tuple: readonly [number, number, number, number, number, number] | undefined;
  /** True when the result came from the immutable bundled table and may be memoised. */
  cacheable: boolean;
}

/** IFC4-pin root attribute indices `[GlobalId, Name, Description, ObjectType, Tag, LongName]`.
 *  Matches `normalizeTypeName` in `generated/schema-registry.ts`: strings already starting with
 *  `Ifc[A-Z]` are matched verbatim without case-folding, so `IfcMATERIAL` misses the pinned
 *  registry while `IfcMaterial`, `IFCMATERIAL`, `ifcmaterial`, and `Ifcmaterial` match. */
export function lookupIfc4RootAttrTuple(type: string): Ifc4RootAttrLookup {
  const tables = getEntityFactTables();
  let packed: number | undefined;
  if (isIfcPascalPrefix(type)) {
    packed = tables.byCanonical.get(type);
  } else {
    const upper = type.toUpperCase();
    if (upper.startsWith('IFC')) packed = tables.byUpper.get(upper);
  }
  if (packed !== undefined) {
    const idx = ((packed >> 11) & 63) - 1;
    if (idx >= 0) return { tuple: IFC4_ROOT_TUPLES[idx], cacheable: true };
  }
  if (liveSchemaFallback !== null) {
    const names = liveSchemaFallback.getAttributeNames(type);
    if (names.length > 0) {
      return {
        tuple: [
          names.indexOf('GlobalId'),
          names.indexOf('Name'),
          names.indexOf('Description'),
          names.indexOf('ObjectType'),
          names.indexOf('Tag'),
          names.indexOf('LongName'),
        ],
        cacheable: false,
      };
    }
  }
  return { tuple: undefined, cacheable: false };
}
