import type {Room} from './session'
import type {Opportunity, Stage} from './opportunities'
import {currentUpdate, stageOrder} from './opportunities'
import type {OutcomeReason} from './followup'
import {DEMO_BUYER_ID, isSampleBuyer} from './model'

export type LearningBucket = {
  outreach: number
  responses: number
  replied: number
  samples: number
  quotes: number
  won: number
  lost: number
  replyRate: number
  eligible: boolean
}
export type OutcomeStageRow = LearningBucket & {stage: Stage}
export type OutcomeTouchRow = LearningBucket & {touch: number}
export type OutcomeReasonRow = {
  reason: OutcomeReason
  won: number
  lost: number
  replied: number
  total: number
  eligible: boolean
}
export type OutcomeVersionRow = {
  version: number | null
  name?: string | null
  opportunities: number
  outreach: number
  responses: number
  touches: OutcomeTouchRow[]
  eligible: boolean
}
export type LearningRecommendation = {
  kind: 'stage' | 'touch' | 'reason'
  key: string
  sample: number
  responses: number
  rate: number
  direction: 'strength' | 'gap'
}
export type OutcomeLearning = {
  minimumSample: number
  associationOnly: true
  stages: OutcomeStageRow[]
  touches: OutcomeTouchRow[]
  reasons: OutcomeReasonRow[]
  versions: OutcomeVersionRow[]
  recommendations: LearningRecommendation[]
  blockedBySample: boolean
}

const REASONS: OutcomeReason[] = ['budget', 'timing', 'fit', 'scope', 'price', 'competitor', 'approval', 'other']

function emptyBucket(): LearningBucket {
  return {outreach: 0, responses: 0, replied: 0, samples: 0, quotes: 0, won: 0, lost: 0,
    replyRate: 0, eligible: false}
}

function addOutcome(bucket: LearningBucket, result: string) {
  if (result === 'sent' || result === 'no_response') {
    bucket.outreach += 1
    return
  }
  bucket.responses += 1
  if (result === 'replied') bucket.replied += 1
  else if (result === 'sample_requested') bucket.samples += 1
  else if (result === 'quotation_requested') bucket.quotes += 1
  else if (result === 'won') bucket.won += 1
  else if (result === 'lost') bucket.lost += 1
}

function finishBucket(bucket: LearningBucket): LearningBucket {
  bucket.replyRate = bucket.outreach ? Math.round(100 * bucket.responses / bucket.outreach) : 0
  bucket.eligible = bucket.outreach >= 3
  return bucket
}

function eventStage(deal: Opportunity | undefined, record: {stage?: Stage; eventId?: string}): Stage | undefined {
  if (record.stage) return record.stage
  if (deal) {
    const event = deal.events.find(item => item.id === record.eventId && item.kind === 'update')
    if (event && event.kind === 'update') return event.stage
    return currentUpdate(deal)?.stage
  }
  return undefined
}

export function outcomeLearning(room: Room): OutcomeLearning {
  const sampleBuyers = new Set<string>([DEMO_BUYER_ID])
  for (const buyer of room.manual ?? []) if (isSampleBuyer(buyer)) sampleBuyers.add(buyer.id)
  const roomDeals = (room.opportunities ?? []).filter(deal => !sampleBuyers.has(deal.buyerId))
  const deals = new Map(roomDeals.map(deal => [deal.id, deal]))
  const stages = new Map(stageOrder.map(stage => [stage, emptyBucket()]))
  const touches = new Map([1, 2, 3, 4].map(touch => [touch, emptyBucket()]))
  const reasons = new Map<OutcomeReason, OutcomeReasonRow>(REASONS.map(reason => [reason, {
    reason, won: 0, lost: 0, replied: 0, total: 0, eligible: false,
  }]))
  const versions = new Map<number | null, LearningBucket & {
    version: number | null; name?: string | null; opportunities: number; touches: Map<number, LearningBucket>;
  }>()
  for (const item of room.playbookHistory ?? []) {
    versions.set(item.version, {
      ...emptyBucket(), version: item.version, name: item.name, opportunities: 0,
      touches: new Map([1, 2, 3, 4].map(touch => [touch, emptyBucket()])),
    })
  }
  for (const deal of roomDeals) {
    if (deal.brandId !== room.brand.id) continue
    const key = typeof deal.playbookVersion === 'number' ? deal.playbookVersion : null
    let bucket = versions.get(key)
    if (!bucket) {
      bucket = {...emptyBucket(), version: key, name: null, opportunities: 0,
        touches: new Map([1, 2, 3, 4].map(touch => [touch, emptyBucket()]))}
      versions.set(key, bucket)
    }
    bucket.opportunities += 1
  }
  const outreachCount = new Map<string, number>()
  const lastTouch = new Map<string, number>()
  const touchLookup = new Map<string, number>()
  for (const record of room.followups ?? []) {
    if (record.status !== 'done' || !record.result) continue
    const deal = deals.get(record.dealId)
    if (!deal) continue
    const result = record.result
    const stage = eventStage(deal, record)
    let touch = record.touch
    if (result === 'sent' || result === 'no_response') {
      if (record.channel === 'email') {
        const next = (outreachCount.get(record.dealId) ?? 0) + 1
        outreachCount.set(record.dealId, next)
        touch = touch ?? Math.min(4, next)
        lastTouch.set(record.dealId, touch)
        touchLookup.set(record.id, touch)
      }
    } else {
      touch = touch ?? (record.replyToOutreachId ? touchLookup.get(record.replyToOutreachId) : undefined)
      touch = touch ?? lastTouch.get(record.dealId)
      if (touch) touchLookup.set(record.id, touch)
    }
    if (stage) addOutcome(stages.get(stage)!, result)
    const versionKey = deal && typeof deal.playbookVersion === 'number' ? deal.playbookVersion : null
    const versionBucket = versions.get(versionKey)
    if (versionBucket) {
      addOutcome(versionBucket, result)
      if (touch) addOutcome(versionBucket.touches.get(touch)!, result)
    }
    if (touch) addOutcome(touches.get(touch)!, result)
    if (record.outcomeReason && reasons.has(record.outcomeReason) &&
        ['replied', 'sample_requested', 'quotation_requested', 'won', 'lost'].includes(result)) {
      const row = reasons.get(record.outcomeReason)!
      row.total += 1
      if (result === 'won') row.won += 1
      else if (result === 'lost') row.lost += 1
      else if (result === 'replied') row.replied += 1
    }
  }
  const stageRows = stageOrder.map(stage => ({stage, ...finishBucket(stages.get(stage)!)}))
  const touchRows = [1, 2, 3, 4].map(touch => ({touch, ...finishBucket(touches.get(touch)!)}))
  const reasonRows = REASONS.map(reason => reasons.get(reason)!)
    .map(row => ({...row, eligible: row.total >= 3})).filter(row => row.total > 0)
    .sort((a, b) => b.total - a.total || a.reason.localeCompare(b.reason))
  const versionRows: OutcomeVersionRow[] = [...versions.values()]
    .map(item => ({
      version: item.version, name: item.name, opportunities: item.opportunities,
      outreach: item.outreach, responses: item.responses,
      touches: [1, 2, 3, 4].map(touch => ({touch, ...finishBucket(item.touches.get(touch)!)})),
      eligible: item.opportunities >= 3 && item.outreach >= 3,
    }))
    .sort((a, b) => (a.version === null ? 1 : 0) - (b.version === null ? 1 : 0) || (b.version ?? 0) - (a.version ?? 0))
  const recommendations: LearningRecommendation[] = []
  const eligibleStages = stageRows.filter(row => row.eligible)
  const strongStages = eligibleStages.filter(row => row.responses > 0)
  if (strongStages.length) {
    const best = [...strongStages].sort((a, b) =>
      b.replyRate - a.replyRate || b.responses - a.responses ||
      stageOrder.indexOf(a.stage) - stageOrder.indexOf(b.stage))[0]
    recommendations.push({kind: 'stage', key: best.stage, sample: best.outreach,
      responses: best.responses, rate: best.replyRate, direction: 'strength'})
  }
  const silentStage = eligibleStages.find(row => row.responses === 0)
  if (silentStage) {
    recommendations.push({kind: 'stage', key: silentStage.stage, sample: silentStage.outreach,
      responses: 0, rate: 0, direction: 'gap'})
  }
  const eligibleTouches = touchRows.filter(row => row.eligible)
  if (eligibleTouches.length) {
    const best = [...eligibleTouches].sort((a, b) =>
      b.replyRate - a.replyRate || b.responses - a.responses || a.touch - b.touch)[0]
    recommendations.push({kind: 'touch', key: String(best.touch), sample: best.outreach,
      responses: best.responses, rate: best.replyRate, direction: 'strength'})
    const weak = [...eligibleTouches].sort((a, b) =>
      a.replyRate - b.replyRate || b.outreach - a.outreach || a.touch - b.touch)[0]
    if (weak.touch !== best.touch && weak.replyRate < best.replyRate) {
      recommendations.push({kind: 'touch', key: String(weak.touch), sample: weak.outreach,
        responses: weak.responses, rate: weak.replyRate, direction: 'gap'})
    }
  }
  for (const row of reasonRows.filter(item => item.eligible).slice(0, 2)) {
    const gap = row.lost >= row.won
    const count = gap ? row.lost : row.won
    recommendations.push({kind: 'reason', key: row.reason, sample: row.total, responses: count,
      rate: row.total ? Math.round(100 * count / row.total) : 0, direction: gap ? 'gap' : 'strength'})
  }
  return {
    minimumSample: 3, associationOnly: true, stages: stageRows, touches: touchRows, reasons: reasonRows,
    versions: versionRows, recommendations: recommendations.slice(0, 5),
    blockedBySample: recommendations.length === 0,
  }
}
