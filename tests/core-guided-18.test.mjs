import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
        for (const extension of ['.ts', '.tsx']) {
          try { return next(specifier + extension, context) } catch {}
        }
      }
      throw error
    }
  },
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: '' }
    if (!/\.tsx?$/.test(url)) return next(url, context)
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    return { format: 'module', shortCircuit: true, source }
  },
})

const {
  buildCockpit, buildDailyBrief, logOutreach, singaporeDate,
} = await import('../features/live/conversation/guided/followup.ts')
const { updateDealFromBrief, currentUpdate } = await import('../features/live/conversation/guided/opportunities.ts')
const { outcomeLearning } = await import('../features/live/conversation/guided/outcome-learning.ts')
const { DailyBrief } = await import('../features/live/conversation/guided/daily-brief.tsx')
const { PlaybookStudio } = await import('../features/live/conversation/guided/settings.tsx')
const { defaultPlaybookDraft, publishablePlaybookDraft } = await import('../features/live/conversation/guided/playbook-draft.ts')

const copy = (en, zh = en) => ({ en, zh })
const brand = {
  id: 'northstar', name: 'Northstar Advisory', project: 'Northstar · UK', product: 'Advisory',
  market: 'UK', positioning: 'Outcome-led', criteria: 'COOs', tone: 'Direct', exclusions: '',
  glossary: 'Cadence = 節奏', signature: 'Northstar Team', approvedClaims: 'Weekly cadence',
  bannedPhrases: '', playbook: 'services', aiModel: 'mimo-v2.6-flash', aiBudgetUsd: 0,
}
const buyer = (id, name) => ({
  id, name, channel: 'w', region: copy('UK', '英國'), signal: copy('Buyer signal', '買家訊號'),
  question: copy('Who reviews?', '邊位審閱？'), date: '2026-12-20', eligibility: 'accepted', version: 1,
})
const update = (id, stage, date = '2026-12-20T00:00:00Z') => ({
  id, date, kind: 'update', stage, note: `${stage} note`, requirements: '', questions: '',
  action: '', timing: '', gaps: [], topics: [],
})
const deal = (id, buyerId, stage = 'discovery', date = '2026-12-20T00:00:00Z', version = 1) => ({
  id, buyerId, brandId: 'northstar', buyerVersion: 1, name: `${stage} opportunity`, playbookVersion: version,
  events: [update(`e-${id}`, stage, date)],
})
const roomFor = (deals, buyers = [buyer('B1', 'Northbank'), buyer('B2', 'Longdan'), buyer('B3', 'Reply Co')]) => ({
  brand: { ...brand, playbookConfig: publishablePlaybookDraft(defaultPlaybookDraft('services', 'en'), 1, 'owner', '2026-12-20T00:00:00Z') },
  playbookHistory: [publishablePlaybookDraft(defaultPlaybookDraft('services', 'en'), 1, 'owner', '2026-12-20T00:00:00Z')],
  enabled: true, memories: [], threads: [], manual: buyers, drafts: [], saved: [], documents: [],
  knowledgeEntries: [], opportunities: deals, followups: [], cadenceEvents: [],
})

test('18A daily brief prioritises replies, due touches, sequence dates and stalled work without duplicates', () => {
  const room = roomFor([
    deal('D1', 'B1', 'discovery', '2026-12-20T00:00:00Z'),
    deal('D2', 'B2', 'discovery', '2026-11-20T00:00:00Z'),
  ])
  const now = new Date('2026-12-20T03:00:00Z')
  room.followups.push({
    id: 'f-due', dealId: 'D1', eventId: 'e-D1', dueDate: '2026-12-20', status: 'open',
    date: now.toISOString(),
  })
  const thread = {
    id: 'T-reply', title: 'Reply needing review', stage: 'report', log: [], brief: {},
    previous: [], selected: [], source: false, activeId: 'B3',
    plan: { id: 'plan', brief: {}, steps: [], decision: 'report', buyerId: 'B3',
      assistant: { reply: { blocked: true, unresolved: false, signals: [], sizes: [], evidence: {} },
        order: ['B3'], buyerId: 'B3', versions: { B3: 1 } } },
  }
  const cockpit = buildCockpit(room, room.manual, [thread], '2026-12-20', 'en')
  const before = JSON.stringify(cockpit)
  const brief = buildDailyBrief(cockpit, '2026-12-20', 10)
  assert.equal(JSON.stringify(cockpit), before)
  assert.equal(brief.counts.reply, 1)
  assert.equal(brief.counts.due, 1)
  assert.equal(brief.counts.sequence, 1)
  assert.equal(brief.entries.filter(entry => entry.key === 'deal:D1').length, 1)
  assert.equal(brief.entries[0].group, 'reply')
  assert.ok(brief.entries.some(entry => entry.group === 'sequence' && entry.item.dealId === 'D2'))
  assert.equal(buildDailyBrief(cockpit, '2026-12-20', 1).entries.length, 1)
})

test('18A logging and in-chat opportunity updates preserve history and add structured outcome data', () => {
  const room = roomFor([deal('D1', 'B1')])
  const d1 = room.opportunities[0]
  const logged = logOutreach(room, d1, { channel: 'email', result: 'no_response', nextWorkingDays: 3,
    now: new Date('2026-12-20T03:00:00Z') })
  assert.equal(logged.followups[0].stage, 'discovery')
  assert.equal(logged.followups[0].touch, 1)
  assert.equal(logged.followups[0].result, 'no_response')
  const lost = logOutreach(logged, d1, { channel: 'email', result: 'lost', nextWorkingDays: 3,
    reason: 'budget', now: new Date('2026-12-21T03:00:00Z') })
  assert.equal(lost.followups.at(-1).outcomeReason, 'budget')
  assert.equal(lost.followups.at(-1).stage, 'discovery')
  const changed = updateDealFromBrief(lost, room.manual[0], d1, 'proposal', 'Proposal scope agreed', 'en')
  const updated = changed.opportunities.find(item => item.id === 'D1')
  assert.equal(currentUpdate(updated).stage, 'proposal')
  assert.equal(updated.events.length, d1.events.length + 1)
  assert.equal(updated.events[0].id, 'e-D1')
  assert.equal(updated.events[0].note, 'discovery note')
  assert.ok(currentUpdate(updated).action)
})

test('18A daily brief renders inline action controls for writers and stays read-only for viewers', () => {
  const room = roomFor([deal('D1', 'B1')])
  room.followups.push({ id: 'f-due', dealId: 'D1', eventId: 'e-D1', dueDate: '2026-12-20',
    status: 'open', date: '2026-12-20T03:00:00Z' })
  const cockpit = buildCockpit(room, room.manual, [], '2026-12-20', 'en')
  const studio = {
    t: (zh, en) => en, lang: 'en', room, cockpit, canWrite: true, isTemp: false,
    setPanel() {}, openReplyThread() {}, openFollowup() {}, snoozeFollowup() {}, controlCadence() {},
    logOutreach() {}, updateOpportunityFromBrief() { return true },
  }
  const html = renderToStaticMarkup(createElement(DailyBrief, { s: studio }))
  assert.match(html, /data-daily-brief/)
  assert.match(html, /Prepare draft/)
  assert.match(html, /Snooze/)
  assert.match(html, /Log outcome/)
  assert.match(html, /Update/)
  assert.match(html, /Open Today/)
  const readonly = renderToStaticMarkup(createElement(DailyBrief, { s: { ...studio, canWrite: false } }))
  assert.match(readonly, /data-daily-brief/)
  assert.doesNotMatch(readonly, /Prepare draft/)
  assert.doesNotMatch(readonly, /Log outcome/)
})

function learningRoom() {
  const v1 = publishablePlaybookDraft(defaultPlaybookDraft('services', 'en'), 1, 'owner', '2026-12-10T00:00:00Z')
  const v2 = publishablePlaybookDraft(defaultPlaybookDraft('services', 'en'), 2, 'owner', '2026-12-12T00:00:00Z')
  const room = {
    ...roomFor([], []),
    brand: { ...brand, playbookConfig: v2 }, playbookHistory: [v1, v2],
    opportunities: [], followups: [],
  }
  const cases = [
    ['d1', 1, 'discovery'], ['d2', 1, 'discovery'], ['d3', 1, 'discovery'], ['d4', 1, 'proposal'],
    ['d5', 2, 'discovery'], ['d6', 2, 'discovery'], ['d7', 2, 'discovery'],
  ]
  for (const [id, version, stage] of cases) {
    room.opportunities.push(deal(id, 'B1', stage, '2026-12-10T00:00:00Z', version))
    room.followups.push({ id: `out1-${id}`, dealId: id, eventId: `e-${id}`, dueDate: '2026-12-10',
      status: 'done', date: '2026-12-10T01:00:00Z', channel: 'email', result: 'sent', stage, touch: 1 })
    if (['d1', 'd2', 'd3'].includes(id)) {
      room.followups.push({ id: `res-${id}`, dealId: id, eventId: `e-${id}`, dueDate: '2026-12-10',
        status: 'done', date: '2026-12-11T01:00:00Z', channel: 'email', result: 'lost', stage: 'discovery',
        touch: 1, replyToOutreachId: `out1-${id}`, outcomeReason: 'budget' })
    }
    if (id === 'd4') {
      room.followups.push({ id: 'out2-d4', dealId: id, eventId: 'e-d4', dueDate: '2026-12-14',
        status: 'done', date: '2026-12-14T01:00:00Z', channel: 'email', result: 'sent', stage: 'proposal', touch: 2 })
      room.followups.push({ id: 'res-d4', dealId: id, eventId: 'e-d4', dueDate: '2026-12-14',
        status: 'done', date: '2026-12-15T01:00:00Z', channel: 'email', result: 'replied', stage: 'proposal',
        touch: 2, replyToOutreachId: 'out2-d4', outcomeReason: 'timing' })
    }
    if (id === 'd5') {
      room.followups.push({ id: 'res-d5', dealId: id, eventId: 'e-d5', dueDate: '2026-12-10',
        status: 'done', date: '2026-12-11T01:00:00Z', channel: 'email', result: 'won', stage: 'discovery',
        touch: 1, replyToOutreachId: 'out1-d5', outcomeReason: 'fit' })
    }
  }
  return room
}

test('18B learning reports stages, touches, pinned-version performance and sample-gated recommendations', () => {
  const room = learningRoom()
  const before = JSON.stringify(room)
  const learning = outcomeLearning(room)
  assert.equal(JSON.stringify(room), before)
  assert.equal(learning.minimumSample, 3)
  assert.equal(learning.associationOnly, true)
  const discovery = learning.stages.find(row => row.stage === 'discovery')
  assert.equal(discovery.eligible, true)
  assert.ok(discovery.outreach >= 6 && discovery.responses >= 4)
  const touch1 = learning.touches.find(row => row.touch === 1)
  assert.equal(touch1.eligible, true)
  assert.equal(learning.touches.find(row => row.touch === 2).eligible, false)
  const budget = learning.reasons.find(row => row.reason === 'budget')
  assert.equal(budget.lost, 3)
  assert.equal(budget.eligible, true)
  const v1 = learning.versions.find(row => row.version === 1)
  const v2 = learning.versions.find(row => row.version === 2)
  assert.equal(v1.touches[0].outreach >= 4, true)
  assert.equal(v2.touches[0].eligible, true)
  assert.ok(learning.recommendations.length > 0)
  assert.ok(learning.recommendations.every(item => item.sample >= 3))
  assert.ok(learning.recommendations.some(item => item.kind === 'reason' && item.key === 'budget'))
  const small = { ...room, opportunities: room.opportunities.slice(0, 1), followups: room.followups.slice(0, 1) }
  const blocked = outcomeLearning(small)
  assert.equal(blocked.blockedBySample, true)
  assert.deepEqual(blocked.recommendations, [])
})

test('18B Playbook Studio renders outcome learning as advisory only', () => {
  const room = learningRoom()
  const learning = outcomeLearning(room)
  const html = renderToStaticMarkup(createElement(PlaybookStudio, {
    lang: 'en', brand: room.brand, history: room.playbookHistory, teamRole: 'owner',
    canWrite: true, actorId: 'owner', learning, onSavePlaybook() {},
  }))
  assert.match(html, /data-playbook-learning/)
  assert.match(html, /Outcome learning/)
  assert.match(html, /Advisory only; suggestions never change this draft/)
  assert.match(html, /Step performance by pinned version/)
  assert.match(html, /data-learning-kind="reason"/)
  assert.match(html, /data-learning-key="budget"/)
})
