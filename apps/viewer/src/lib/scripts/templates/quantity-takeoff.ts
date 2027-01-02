/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export {} // module boundary (stripped by transpiler)

// ── Quantity Takeoff ────────────────────────────────────────────────────
// Stakeholder: Cost Estimator / Project Manager
//
// Aggregates quantities (area, volume, length, width, height) across all
// structural and architectural element types. This combines what would
// require opening the properties panel for each element individually,
// manually recording numbers, and aggregating in a spreadsheet. The
// script does it in seconds and exports a ready-to-use CSV.
// ─────────────────────────────────────────────────────────────────────────

const ELEMENT_TYPES = [
  'IfcWall', 'IfcWallStandardCase',
  'IfcSlab',
  'IfcColumn',
  'IfcBeam',
  'IfcDoor', 'IfcDoorStandardCase',
  'IfcWindow',
  'IfcCovering',
  'IfcCurtainWall',
  'IfcRoof',
  'IfcStair', 'IfcStairFlight',
  'IfcRailing',
  'IfcPlate',
  'IfcMember',
  'IfcFooting',
  'IfcPile',
]

// Quantities we care about (case-insensitive matching)
const QTY_KEYS = ['area', 'volume', 'length', 'width', 'height', 'netarea', 'netsidearea', 'netvolume', 'grossarea', 'grossvolume', 'perimeter']

/**
 * One figure per element for the summary table, taken from the IFC standard
 * base-quantity names in priority order. Summing every quantity whose name
 * merely CONTAINS "volume" added GrossVolume, NetVolume and each exporter's
 * localised duplicates ("Brutto-Volumen der Wand", "Konditionales Volumen", …)
 * together, overstating a wall's volume ~3x; "area" likewise added a wall's
 * side area to its footprint area. Area priority runs side -> plan -> plain so
 * each class lands on the area that describes it: walls on GrossSideArea,
 * slabs and roofs on GrossArea, doors and windows on Area.
 */
const VOLUME_PRIORITY = ['GrossVolume', 'NetVolume']
const AREA_PRIORITY = ['GrossSideArea', 'NetSideArea', 'GrossArea', 'NetArea', 'Area']

/** Cap per type; beyond it the sums are extrapolated and labelled as such. */
const SAMPLE_CAP = 500

type UnitDim = 'length' | 'area' | 'volume'
type QuantityKind = UnitDim | 'count' | 'weight' | 'time' | 'number' | 'other'
type RawQuantity = BimQuantitySet['quantities'][number]

function isUnitDim(kind: QuantityKind): kind is UnitDim {
  return kind === 'length' || kind === 'area' || kind === 'volume'
}

const SI_FALLBACK: Record<UnitDim, { symbol: string; siScale: number }> = {
  length: { symbol: 'm', siScale: 1 },
  area: { symbol: 'm²', siScale: 1 },
  volume: { symbol: 'm³', siScale: 1 },
}

interface TypeTakeoff {
  type: string
  count: number
  sampled: number
  quantities: Record<string, { name: string; sum: number; count: number; unit: string }>
  area: { sum: number; count: number }
  volume: { sum: number; count: number }
}

console.log('═══════════════════════════════════════')
console.log('  QUANTITY TAKEOFF')
console.log('═══════════════════════════════════════')
console.log('')

// One query, grouped by each element's CONCRETE class. `byType` already expands
// to subtypes, so querying `IfcWall` and `IfcWallStandardCase` separately
// returned the same walls twice and reported them as two types.
const elements = bim.query.byType(...ELEMENT_TYPES)
const byClass = new Map<string, BimEntity[]>()
for (const e of elements) {
  const list = byClass.get(e.Type)
  if (list) list.push(e)
  else byClass.set(e.Type, [e])
}

const unitsByModel = new Map<string, BimSdk.ProjectUnitsData | null>()
function getModelUnits(modelId: string): BimSdk.ProjectUnitsData | null {
  if (!unitsByModel.has(modelId)) unitsByModel.set(modelId, bim.model.units(modelId))
  return unitsByModel.get(modelId) ?? null
}

function resolveTargetUnit(modelId: string | undefined, dim: UnitDim): { symbol: string; siScale: number } {
  const unit = modelId !== undefined ? getModelUnits(modelId)?.[dim] : bim.model.units()?.[dim]
  return unit && !unit.unresolved ? { symbol: unit.symbol, siScale: unit.siScale } : SI_FALLBACK[dim]
}

const primaryModelId = elements[0]?.ref.modelId
const targetUnits: Record<UnitDim, { symbol: string; siScale: number }> = {
  length: resolveTargetUnit(primaryModelId, 'length'),
  area: resolveTargetUnit(primaryModelId, 'area'),
  volume: resolveTargetUnit(primaryModelId, 'volume'),
}

function quantityKind(q: RawQuantity): QuantityKind {
  // QuantityType: Length = 0, Area = 1, Volume = 2, Count = 3, Weight = 4, Time = 5, Number = 6.
  // Check the IFC kind first so a name cannot override a dimension; fall back
  // to the name only when `type` is absent.
  if (q.type === 0) return 'length'
  if (q.type === 1) return 'area'
  if (q.type === 2) return 'volume'
  if (q.type === 3) return 'count'
  if (q.type === 4) return 'weight'
  if (q.type === 5) return 'time'
  if (q.type === 6) return 'number'
  if (q.type !== undefined) return 'other'
  const lower = q.name.toLowerCase()
  if (lower.includes('area')) return 'area'
  if (lower.includes('volume')) return 'volume'
  if (lower.includes('length') || lower.includes('width') || lower.includes('height') || lower.includes('perimeter')) return 'length'
  return 'other'
}

type ResolvedQuantity =
  | { ok: true; bucketKey: string; label: string; value: number; unit: string }
  | { ok: false }

function resolveQuantity(modelId: string, q: RawQuantity, kind: QuantityKind): ResolvedQuantity {
  if (q.value === null || q.explicitUnitUnresolved) return { ok: false }
  if (isUnitDim(kind)) {
    let sourceScale: number
    if (q.explicitUnitSiScale !== undefined) {
      sourceScale = q.explicitUnitSiScale
    } else if (q.explicitUnit !== undefined && q.explicitUnit !== '') {
      return { ok: false }
    } else {
      const projectUnit = getModelUnits(modelId)?.[kind]
      if (!projectUnit || projectUnit.unresolved) return { ok: false }
      sourceScale = projectUnit.siScale
    }
    if (!Number.isFinite(sourceScale) || sourceScale <= 0) return { ok: false }
    return {
      ok: true,
      bucketKey: kind + ':' + q.name,
      label: q.name,
      value: q.value * (sourceScale / targetUnits[kind].siScale),
      unit: targetUnits[kind].symbol,
    }
  }
  if (q.explicitUnitSiScale !== undefined && (!Number.isFinite(q.explicitUnitSiScale) || q.explicitUnitSiScale <= 0)) {
    return { ok: false }
  }
  // Mass and time are not in `bim.model.units()`, so they require a resolved
  // unit (either own `Unit` or the owning project's MASSUNIT/TIMEUNIT); never
  // export or sum an unlabelled mass/time quantity across models.
  if (kind === 'weight' || kind === 'time') {
    if (q.explicitUnit === undefined || q.explicitUnitSiScale === undefined) {
      return { ok: false }
    }
    return {
      ok: true,
      bucketKey: kind + ':' + q.name + ':u:' + q.explicitUnit + ':' + q.explicitUnitSiScale,
      label: q.name + ' (' + kind + ')',
      value: q.value,
      unit: q.explicitUnit,
    }
  }
  // Keep each non-L/A/V kind on its own row, and never combine values whose
  // unit differs (different explicit units vs dimensionless count/number).
  const hasExplicit = q.explicitUnit !== undefined || q.explicitUnitSiScale !== undefined
  const unitKey = hasExplicit
    ? 'u:' + (q.explicitUnit ?? '') + ':' + (q.explicitUnitSiScale ?? '')
    : (kind === 'count' || kind === 'number') ? 'd' : 'm:' + modelId
  return {
    ok: true,
    bucketKey: kind + ':' + q.name + ':' + unitKey,
    label: q.name + ' (' + kind + ')',
    value: q.value,
    unit: q.explicitUnit ?? '',
  }
}

const takeoffs: TypeTakeoff[] = []
let omittedUnreadableUnits = 0

for (const [type, entities] of byClass) {
  const sample = entities.length > SAMPLE_CAP ? entities.slice(0, SAMPLE_CAP) : entities
  const takeoff: TypeTakeoff = {
    type, count: entities.length, sampled: sample.length, quantities: {},
    area: { sum: 0, count: 0 }, volume: { sum: 0, count: 0 },
  }

  for (const entity of sample) {
    // Keyed by `${dim}:${name}` for length/area/volume so unlike kinds never
    // collide; `null` records an unreadable unit so lower-priority siblings do
    // not silently replace it (even when the unreadable value is 0).
    const byDimName = new Map<string, number | null>()
    for (const qset of bim.query.quantities(entity)) {
      for (const q of qset.quantities) {
        if (q.value === null) continue
        const lower = q.name.toLowerCase()
        if (!QTY_KEYS.some(k => lower.includes(k))) continue
        const kind = quantityKind(q)
        const resolved = resolveQuantity(entity.ref.modelId, q, kind)
        if (!resolved.ok) {
          omittedUnreadableUnits++
          if (isUnitDim(kind)) {
            const dimSlot = kind + ':' + q.name
            if (!byDimName.has(dimSlot)) byDimName.set(dimSlot, null)
          }
          continue
        }
        if (resolved.value === 0) continue
        if (!takeoff.quantities[resolved.bucketKey]) {
          takeoff.quantities[resolved.bucketKey] = { name: resolved.label, sum: 0, count: 0, unit: resolved.unit }
        }
        takeoff.quantities[resolved.bucketKey].sum += resolved.value
        takeoff.quantities[resolved.bucketKey].count++
        if (isUnitDim(kind)) {
          const dimSlot = kind + ':' + q.name
          if (!byDimName.has(dimSlot)) byDimName.set(dimSlot, resolved.value)
        }
      }
    }
    const volume = VOLUME_PRIORITY.map(n => byDimName.get('volume:' + n)).find(v => v !== undefined)
    if (volume !== undefined && volume !== null) { takeoff.volume.sum += volume; takeoff.volume.count++ }
    const area = AREA_PRIORITY.map(n => byDimName.get('area:' + n)).find(v => v !== undefined)
    if (area !== undefined && area !== null) { takeoff.area.sum += area; takeoff.area.count++ }
  }

  // Scale up if sampled -- the report says so below rather than presenting an
  // extrapolation as a measured total.
  if (sample.length < entities.length) {
    const factor = entities.length / sample.length
    for (const q of Object.values(takeoff.quantities)) q.sum *= factor
    takeoff.area.sum *= factor
    takeoff.volume.sum *= factor
  }

  takeoffs.push(takeoff)
}

if (takeoffs.length === 0) {
  console.log('No ' + ELEMENT_TYPES.join(', ') + ' elements in this model, so there is nothing to take off.')
} else {
  // ── Report ────────────────────────────────────────────────────────────
  console.log('Scanned ' + elements.length + ' elements across ' + takeoffs.length + ' classes')
  console.log('')

  for (const t of takeoffs.sort((a, b) => b.count - a.count)) {
    const extrapolated = t.sampled < t.count ? '  [extrapolated from ' + t.sampled + ' of ' + t.count + ']' : ''
    console.log('── ' + t.type + ' (' + t.count + ')' + extrapolated + ' ──')
    const qEntries = Object.values(t.quantities).sort((a, b) => b.sum - a.sum)
    if (qEntries.length === 0) {
      console.log('  (no quantities defined)')
    } else {
      for (const q of qEntries) {
        const avg = q.sum / q.count
        const suffix = q.unit ? ' ' + q.unit : ''
        console.log('  ' + q.name + ': total=' + q.sum.toFixed(2) + suffix + '  avg=' + avg.toFixed(2) + suffix + '  (from ' + q.count + ' entities)')
      }
    }
    console.log('')
  }

  // ── Summary table ─────────────────────────────────────────────────────
  const areaHeading = 'Area (' + targetUnits.area.symbol + ')'
  const volHeading = 'Volume (' + targetUnits.volume.symbol + ')'
  const areaW = Math.max(10, areaHeading.length)
  const volW = Math.max(9, volHeading.length)
  console.log('── Summary (one standard base quantity per element) ──')
  console.log('Class'.padEnd(27) + '| Count | ' + areaHeading.padStart(areaW) + ' | ' + volHeading.padStart(volW))
  console.log('-'.repeat(27) + '+-------+' + '-'.repeat(areaW + 2) + '+' + '-'.repeat(volW + 1))
  for (const t of takeoffs) {
    const typeStr = t.type.padEnd(27).slice(0, 27)
    const countStr = String(t.count).padStart(5)
    const areaStr = t.area.count > 0 ? t.area.sum.toFixed(1) : '-'
    const volStr = t.volume.count > 0 ? t.volume.sum.toFixed(2) : '-'
    const mark = t.sampled < t.count ? '  *' : ''
    console.log(typeStr + '| ' + countStr + ' | ' + areaStr.padStart(areaW) + ' | ' + volStr.padStart(volW) + mark)
  }
  if (takeoffs.some(t => t.sampled < t.count)) {
    console.log('* extrapolated from the first ' + SAMPLE_CAP + ' elements of the class')
  }
  if (omittedUnreadableUnits > 0) {
    console.warn('Omitted ' + omittedUnreadableUnits + ' quantity value' + (omittedUnreadableUnits === 1 ? '' : 's') + ' with an unreadable unit.')
  }
}

// ── Export ───────────────────────────────────────────────────────────────
// Build a flat entity list with quantities for CSV export
let allElements = bim.query.byType(...ELEMENT_TYPES)
// Respect the active advanced filter, if one is set, so the CSV matches the
// current filtered view rather than the whole model (issue #1107).
const activeFilter = bim.query.matchingActiveFilter()
if (activeFilter) {
  const keep = new Set(activeFilter.map(e => e.ref.modelId + ':' + e.ref.expressId))
  const before = allElements.length
  allElements = allElements.filter(e => keep.has(e.ref.modelId + ':' + e.ref.expressId))
  console.log('Active filter applied: ' + allElements.length + ' of ' + before + ' elements')
}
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

if (allElements.length > 0) {
  const csv = bim.export.csv(allElements, {
    columns: ['Name', 'Type', 'ObjectType', 'GlobalId'],
    targetUnits,
    quantityColumns: { nameIncludes: QTY_KEYS, includeOpeningDimensions: true },
    filename: 'quantity-takeoff.csv'
  })
  console.log('')
  console.log('Exported ' + allElements.length + ' elements (' + countHeaderColumns(csv) + ' columns) to quantity-takeoff.csv')
}
