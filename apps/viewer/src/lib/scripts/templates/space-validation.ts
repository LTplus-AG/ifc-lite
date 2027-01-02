/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export {} // module boundary (stripped by transpiler)

// ── Space & Room Validation ─────────────────────────────────────────────
// Stakeholder: Facility Manager / Architect
//
// Validates IfcSpace entities for operations handover readiness. Checks
// that every space has a Name, LongName, area and volume quantities,
// and required properties. Generates a room schedule with measurements
// and flags incomplete spaces. This would take hours of clicking through
// individual spaces in the property panel.
// ─────────────────────────────────────────────────────────────────────────

bim.viewer.resetColors()
bim.viewer.resetVisibility()

const spaces = bim.query.byType('IfcSpace')

if (spaces.length === 0) {
  console.warn('No IfcSpace entities found in this model.')
  console.log('')
  console.log('This script validates room/space data. Models without')
  console.log('IfcSpace entities are missing spatial programming data.')
  console.log('')
  // Show what spatial types exist
  const spatialTypes = bim.query.byType('IfcBuildingStorey', 'IfcBuilding', 'IfcSite')
  if (spatialTypes.length > 0) {
    console.log('Spatial structure found:')
    for (const e of spatialTypes) {
      console.log('  ' + e.Type + ': ' + (e.Name || '<unnamed>'))
    }
  }
  throw new Error('no spaces')
}

// ── 1. Resolve target units & extract space data ────────────────────────
type UnitDim = 'length' | 'area' | 'volume'
type RawQuantity = BimQuantitySet['quantities'][number]

const SI_FALLBACK: Record<UnitDim, { symbol: string; siScale: number }> = {
  length: { symbol: 'm', siScale: 1 },
  area: { symbol: 'm²', siScale: 1 },
  volume: { symbol: 'm³', siScale: 1 },
}

const unitsByModel = new Map<string, BimSdk.ProjectUnitsData | null>()
function getModelUnits(modelId: string): BimSdk.ProjectUnitsData | null {
  if (!unitsByModel.has(modelId)) unitsByModel.set(modelId, bim.model.units(modelId))
  return unitsByModel.get(modelId) ?? null
}

function resolveTargetUnit(modelId: string, dim: UnitDim): { symbol: string; siScale: number } {
  const unit = getModelUnits(modelId)?.[dim]
  return unit && !unit.unresolved ? { symbol: unit.symbol, siScale: unit.siScale } : SI_FALLBACK[dim]
}

const primaryModelId = spaces[0].ref.modelId
const targetUnits: Record<UnitDim, { symbol: string; siScale: number }> = {
  length: resolveTargetUnit(primaryModelId, 'length'),
  area: resolveTargetUnit(primaryModelId, 'area'),
  volume: resolveTargetUnit(primaryModelId, 'volume'),
}

function quantityDimension(q: RawQuantity): UnitDim | 'other' | null {
  // QuantityType: Length = 0, Area = 1, Volume = 2
  if (q.type === 0) return 'length'
  if (q.type === 1) return 'area'
  if (q.type === 2) return 'volume'
  if (q.type !== undefined) return 'other'
  return null
}

function convertQuantity(
  modelId: string,
  q: RawQuantity,
  dim: UnitDim,
): { ok: true; value: number } | { ok: false } {
  if (q.value === null || q.explicitUnitUnresolved) return { ok: false }
  let sourceScale: number
  if (q.explicitUnitSiScale !== undefined) {
    sourceScale = q.explicitUnitSiScale
  } else if (q.explicitUnit !== undefined && q.explicitUnit !== '') {
    return { ok: false }
  } else {
    const projectUnit = getModelUnits(modelId)?.[dim]
    if (!projectUnit || projectUnit.unresolved) return { ok: false }
    sourceScale = projectUnit.siScale
  }
  if (!Number.isFinite(sourceScale) || sourceScale <= 0) return { ok: false }
  return { ok: true, value: q.value * (sourceScale / targetUnits[dim].siScale) }
}

function inferUntypedDim(name: string): UnitDim | null {
  const lower = name.toLowerCase()
  if (lower.includes('area')) return 'area'
  if (lower.includes('volume')) return 'volume'
  if (lower.includes('length') || lower.includes('width') || lower.includes('height') || lower.includes('perimeter')) return 'length'
  return null
}

interface SpaceData {
  entity: BimEntity
  area: number | null
  volume: number | null
  perimeter: number | null
  height: number | null
  longName: string | null
  category: string | null
  occupancy: string | null
  issues: string[]
}

const spaceData: SpaceData[] = []
// Collect property paths for CSV export (quantity columns are planned on the host)
const spacePropPaths = new Set<string>()
let omittedUnreadableUnits = 0

for (const space of spaces) {
  const data: SpaceData = {
    entity: space, area: null, volume: null, perimeter: null, height: null,
    longName: null, category: null, occupancy: null, issues: []
  }

  // Extract quantities by their standard Qto_SpaceBaseQuantities names, in
  // priority order. Check the quantity's own kind against the expected dimension
  // (inferring only when `type` is absent) so a Count or Length named like an
  // area is never scaled or summed as an area.
  const qsets = bim.query.quantities(space)
  const byDimName = new Map<string, RawQuantity>()
  for (const qset of qsets) {
    for (const q of qset.quantities) {
      if (typeof q.value === 'number') {
        const dim = quantityDimension(q)
        if (dim !== 'other') {
          const key = (dim ?? 'untyped') + ':' + q.name
          if (!byDimName.has(key)) byDimName.set(key, q)
        }
        const resolvedDim = dim === 'other' ? null : (dim ?? inferUntypedDim(q.name))
        if (resolvedDim) {
          if (!convertQuantity(space.ref.modelId, q, resolvedDim).ok) omittedUnreadableUnits++
        } else if (dim === 'other') {
          const isMassOrTime = q.type === 4 || q.type === 5
          const scaleOk = q.explicitUnitSiScale === undefined || (Number.isFinite(q.explicitUnitSiScale) && q.explicitUnitSiScale > 0)
          const unitCertain = !q.explicitUnitUnresolved && scaleOk
            && (!isMassOrTime || (q.explicitUnit !== undefined && q.explicitUnitSiScale !== undefined))
          if (!unitCertain) omittedUnreadableUnits++
        } else if (q.explicitUnitUnresolved) {
          omittedUnreadableUnits++
        }
      }
    }
  }
  const pick = (names: string[], dim: UnitDim): number | null => {
    for (const name of names) {
      const raw = byDimName.get(dim + ':' + name) ?? byDimName.get('untyped:' + name)
      if (raw === undefined) continue
      const converted = convertQuantity(space.ref.modelId, raw, dim)
      return converted.ok ? converted.value : null
    }
    return null
  }
  data.area = pick(['NetFloorArea', 'GrossFloorArea'], 'area')
  data.volume = pick(['NetVolume', 'GrossVolume'], 'volume')
  data.perimeter = pick(['GrossPerimeter', 'NetPerimeter'], 'length')
  data.height = pick(['Height', 'FinishCeilingHeight'], 'length')

  // Extract properties
  const psets = bim.query.properties(space)
  for (const pset of psets) {
    for (const p of pset.properties) {
      const lower = p.name.toLowerCase()
      if (lower === 'longname' && p.value) data.longName = String(p.value)
      if (lower === 'category' && p.value) data.category = String(p.value)
      if (lower === 'occupancytype' && p.value) data.occupancy = String(p.value)
      if (p.value !== null && p.value !== '') spacePropPaths.add(pset.name + '.' + p.name)
    }
  }

  // `LongName` is an EXPRESS attribute of IfcSpace (the room's human name --
  // "Schlafzimmer", where `Name` is the room number "4"), not a property-set
  // value, so the pset scan above can never find it. Reading only psets flagged
  // every room of every model "Missing LongName" and named the schedule rows by
  // number.
  if (!data.longName) {
    const longName = bim.query.attributes(space).find(a => a.name === 'LongName')?.value
    if (longName !== null && longName !== undefined && longName !== '') data.longName = String(longName)
  }
  if (!data.longName && space.Description) data.longName = space.Description

  // Check for issues
  if (!space.Name || space.Name === '') data.issues.push('Missing Name')
  if (!data.longName) data.issues.push('Missing LongName/Description')
  if (data.area === null) data.issues.push('Missing Area')
  if (data.volume === null) data.issues.push('Missing Volume')

  spaceData.push(data)
}

// ── 2. Classify spaces ─────────────────────────────────────────────────
const complete = spaceData.filter(s => s.issues.length === 0)
const incomplete = spaceData.filter(s => s.issues.length > 0)

// ── 3. Color-code ───────────────────────────────────────────────────────
const batches: Array<{ entities: BimEntity[]; color: string }> = []
if (complete.length > 0) batches.push({ entities: complete.map(s => s.entity), color: '#27ae60' })
const minor = incomplete.filter(s => s.issues.length <= 2)
const major = incomplete.filter(s => s.issues.length > 2)
if (minor.length > 0) batches.push({ entities: minor.map(s => s.entity), color: '#f39c12' })
if (major.length > 0) batches.push({ entities: major.map(s => s.entity), color: '#e74c3c' })
if (batches.length > 0) bim.viewer.colorizeAll(batches)

// ── 4. Report ───────────────────────────────────────────────────────────
console.log('═══════════════════════════════════════')
console.log('  SPACE & ROOM VALIDATION')
console.log('═══════════════════════════════════════')
console.log('')
console.log('Spaces found: ' + spaces.length)
console.log('  Complete:     ' + complete.length + '  ● green')
console.log('  Minor issues: ' + minor.length + '  ● orange (1-2 issues)')
console.log('  Major issues: ' + major.length + '  ● red (3+ issues)')

// ── 5. Room schedule ────────────────────────────────────────────────────
const areaHeading = 'Area (' + targetUnits.area.symbol + ')'
const volHeading = 'Volume (' + targetUnits.volume.symbol + ')'
const heightHeading = 'Height (' + targetUnits.length.symbol + ')'
const areaW = Math.max(8, areaHeading.length)
const volW = Math.max(9, volHeading.length)
const heightW = Math.max(8, heightHeading.length)
const divider = '-'.repeat(24) + '+' + '-'.repeat(areaW + 2) + '+' + '-'.repeat(volW + 2) + '+' + '-'.repeat(heightW + 2) + '+-------'

console.log('')
console.log('── Room Schedule (' + targetUnits.area.symbol + ', ' + targetUnits.volume.symbol + ', ' + targetUnits.length.symbol + ') ──')
console.log('Name'.padEnd(24) + '| ' + areaHeading.padEnd(areaW) + ' | ' + volHeading.padEnd(volW) + ' | ' + heightHeading.padEnd(heightW) + ' | Status')
console.log(divider)

// Sort by name
const sorted = [...spaceData].sort((a, b) => {
  const nameA = a.entity.Name || 'zzz'
  const nameB = b.entity.Name || 'zzz'
  return nameA.localeCompare(nameB)
})

let totalArea = 0
let totalVolume = 0

for (const s of sorted) {
  const label = s.longName ? (s.entity.Name ? s.entity.Name + ' ' + s.longName : s.longName) : (s.entity.Name || '<unnamed>')
  const name = label.padEnd(24).slice(0, 24)
  const area = (s.area !== null ? s.area.toFixed(1) : '-').padEnd(areaW)
  const vol = (s.volume !== null ? s.volume.toFixed(1) : '-').padEnd(volW)
  const height = (s.height !== null ? s.height.toFixed(2) : '-').padEnd(heightW)
  const status = s.issues.length === 0 ? 'OK' : s.issues.length + ' issues'
  console.log(name + '| ' + area + ' | ' + vol + ' | ' + height + ' | ' + status)
  if (s.area !== null) totalArea += s.area
  if (s.volume !== null) totalVolume += s.volume
}

console.log(divider)
console.log('TOTALS'.padEnd(24) + '| ' + totalArea.toFixed(1).padEnd(areaW) + ' | ' + totalVolume.toFixed(1).padEnd(volW) + ' |')

if (omittedUnreadableUnits > 0) {
  console.warn('Omitted ' + omittedUnreadableUnits + ' quantity value' + (omittedUnreadableUnits === 1 ? '' : 's') + ' with an unreadable unit.')
}

// ── 6. Category breakdown ───────────────────────────────────────────────
const categories: Record<string, { count: number; area: number }> = {}
for (const s of spaceData) {
  const cat = s.category || s.entity.ObjectType || 'Uncategorized'
  if (!categories[cat]) categories[cat] = { count: 0, area: 0 }
  categories[cat].count++
  if (s.area !== null) categories[cat].area += s.area
}

if (Object.keys(categories).length > 1) {
  console.log('')
  console.log('── By Category (' + targetUnits.area.symbol + ') ──')
  for (const [cat, data] of Object.entries(categories).sort((a, b) => b[1].area - a[1].area)) {
    console.log('  ' + cat + ': ' + data.count + ' spaces, area ' + data.area.toFixed(1) + ' ' + targetUnits.area.symbol)
  }
}

// ── 7. Issue details ────────────────────────────────────────────────────
if (incomplete.length > 0) {
  console.log('')
  console.warn('── Incomplete Spaces ──')
  const issueCount: Record<string, number> = {}
  for (const s of incomplete) {
    for (const issue of s.issues) {
      issueCount[issue] = (issueCount[issue] || 0) + 1
    }
  }
  for (const [issue, count] of Object.entries(issueCount).sort((a, b) => b[1] - a[1])) {
    console.warn('  ' + issue + ': ' + count + ' spaces')
  }
}

// ── 8. Export ────────────────────────────────────────────────────────────
function countHeaderColumns(csv: string): number {
  const nl = csv.indexOf('\n')
  const line = nl >= 0 ? csv.slice(0, nl) : csv
  let cols = 1
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') inQuotes = !inQuotes
    else if (ch === ',' && !inQuotes) cols++
  }
  return cols
}

const spPropCols = Array.from(spacePropPaths).sort().slice(0, 15)
const csv = bim.export.csv(spaces, {
  columns: ['Name', 'Type', 'GlobalId', 'Description', 'ObjectType', ...spPropCols],
  targetUnits,
  quantityColumns: { maxColumns: 15 },
  filename: 'room-schedule.csv'
})
console.log('')
console.log('Exported ' + spaces.length + ' spaces (' + countHeaderColumns(csv) + ' columns) to room-schedule.csv')
