import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (specifier.startsWith('.')) {
        try { return next(specifier + '.ts', context) } catch { /* fall through */ }
      }
      throw error
    }
  },
  load(url, context, next) {
    if (/\.ts$/.test(url)) {
      return {
        format: 'module', shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      }
    }
    return next(url, context)
  },
})

const { feedbackTaskForStage, modeSummary, pilotPath, PILOT_PATH_STEPS } =
  await import('../features/live/conversation/guided/pilot-path.ts')
const {
  appendLocalFeedback, appendPilotEvent, loadLocalFeedback, loadPilotEvents, MAX_LOCAL_FEEDBACK,
  MAX_PILOT_EVENTS, sanitizePilotEvent, serializeLocalFeedback, serializePilotEvents, summarizeBlockers,
} = await import('../features/live/conversation/guided/pilot-events.ts')
const { summarizeArchiveChange } = await import('../features/live/conversation/guided/change-summary.ts')
const { DEMO_BUYER_ID } = await import('../features/live/conversation/guided/model.ts')

const brand = {
  id: 'northstar', name: 'Northstar Advisory', project: 'UK advisory', product: 'Forecast model',
  market: 'UK', positioning: 'Outcome-led advisory', criteria: 'COOs and finance leaders', tone: 'Clear',
  exclusions: '', playbook: 'services',
}
const brief = { product: 'Forecast model', market: 'UK', count: 2, email: true, language: 'en', revision: 1 }
const realBuyer = {
  id: 'buyer-1', name: 'Harbour Foods', channel: 'w', region: { en: 'UK', zh: '英國' },
  signal: { en: 'Evaluating.', zh: '評估中。' }, question: { en: 'What matters?', zh: '最重視咩？' },
  date: '2026-12-17', eligibility: 'accepted', version: 1,
}
const secondBuyer = { ...realBuyer, id: 'buyer-2', name: 'Contoso Retail' }
const doc = {
  id: 'doc-1', name: 'northstar-brief.md', kind: 'file', sourceType: 'md', date: '2026-12-17',
  version: 1, characters: 60, chunks: [{ id: 'c1', text: 'Forecast model and weekly cadence.' }],
}
const citedThread = {
  id: 'thread-1', title: 'Ask brief', stage: 'shortlist', compose: '', source: true, previous: [],
  selected: ['buyer-1', 'buyer-2'], brief,
  log: [{
    by: 'assistant', text: 'Cited answer', citations: [{
      docId: 'doc-1', docName: 'northstar-brief.md', sourceType: 'md', chunkId: 'c1',
      heading: 'Deliverables', excerpt: 'Forecast model',
    }],
  }],
}
const workingDraft = {
  id: 'draft-1', buyerId: 'buyer-1', brandId: 'northstar', brandName: 'Northstar Advisory',
  subject: 'Forecast model', body: 'Hello Harbour Foods team,', version: 0, brief, date: '2026-12-17',
}
const event = (id, stage) => ({
  id, kind: 'update', stage, date: '2026-12-17T00:00:00Z', note: 'Confirmed update', requirements: '',
  questions: '', action: '', timing: '', gaps: [], topics: [],
})
const deal = {
  id: 'deal-1', buyerId: 'buyer-1', buyerVersion: 1, brandId: 'northstar',
  name: 'Advisory diagnostic', events: [event('e1', 'identified')],
}
const followup = {
  id: 'follow-1', dealId: 'deal-1', eventId: 'e1', dueDate: '2026-12-21', status: 'open',
  date: '2026-12-17T00:00:00Z',
}
const baseRoom = {
  brand, enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [],
  documents: [], opportunities: [], followups: [],
}

test('pilotPath tracks the seven first-run steps in order and isolates sample buyers', () => {
  assert.deepEqual([...PILOT_PATH_STEPS], ['profile', 'document', 'sourced', 'shortlist', 'draft', 'opportunity', 'followup'])
  const blank = { ...baseRoom, brand: { ...brand, name: 'My brand' } }
  const start = pilotPath(blank, { mode: 'clean', profileConfirmed: true }, [])
  assert.equal(start.done, 0)
  assert.equal(start.next, 'profile')
  assert.equal(start.complete, false)

  const profile = { ...baseRoom, brand }
  let path = pilotPath(profile, { mode: 'clean', profileConfirmed: true }, [])
  assert.equal(path.done, 1)
  assert.equal(path.next, 'document')

  path = pilotPath({ ...profile, documents: [doc] }, { mode: 'clean', profileConfirmed: true }, [])
  assert.equal(path.next, 'sourced')

  path = pilotPath({ ...profile, documents: [doc], threads: [citedThread] }, { mode: 'clean', profileConfirmed: true },
    [realBuyer, secondBuyer])
  assert.equal(path.next, 'draft')
  assert.equal(path.steps.find(step => step.id === 'shortlist').count, 2)
  assert.equal(pilotPath({ ...profile, documents: [doc], threads: [citedThread] },
    { mode: 'clean', profileConfirmed: true }, []).next, 'shortlist')

  const sample = {
    ...realBuyer, id: DEMO_BUYER_ID, name: 'Demo buyer', sample: true,
  }
  const sampleRoom = {
    ...profile, manual: [sample], documents: [doc],
    threads: [{ ...citedThread, selected: [DEMO_BUYER_ID] }],
    opportunities: [{ ...deal, id: 'demo-deal', buyerId: DEMO_BUYER_ID }],
    followups: [{ ...followup, id: 'demo-follow', dealId: 'demo-deal' }],
  }
  const withSampleOnly = pilotPath(sampleRoom, { mode: 'clean', profileConfirmed: true }, [sample])
  assert.equal(withSampleOnly.next, 'shortlist')
  assert.equal(withSampleOnly.steps.find(step => step.id === 'shortlist').count, 0)
  assert.equal(withSampleOnly.steps.find(step => step.id === 'opportunity').count, 0)
  assert.equal(withSampleOnly.steps.find(step => step.id === 'followup').done, false)

  const full = {
    ...profile, manual: [realBuyer, secondBuyer], documents: [doc], threads: [citedThread],
    drafts: [{ ...workingDraft, version: 1, threadId: 'thread-1' }],
    saved: [{ threadId: 'thread-1', ids: ['buyer-1', 'buyer-2'], brief }],
    opportunities: [deal], followups: [followup],
  }
  path = pilotPath(full, { mode: 'clean', profileConfirmed: true }, [realBuyer, secondBuyer])
  assert.equal(path.done, 7)
  assert.equal(path.complete, true)
  assert.equal(path.percent, 100)
  assert.equal(path.next, undefined)
})

test('mode and feedback context labels stay explicit in both languages', () => {
  const live = modeSummary('live')
  assert.equal(live.key, 'live')
  assert.equal(live.en, 'Live · Go')
  assert.match(live.detailEn, /Go allowance only.*paid fallback is off.*no email/i)
  assert.match(live.detailZh, /Go 額度.*付費後備.*唔會寄出/i)
  const simulation = modeSummary('simulation')
  assert.equal(simulation.key, 'simulation')
  assert.match(simulation.en, /Offline simulation/)
  assert.match(simulation.detailEn, /No model calls/)
  const rules = modeSummary('rules', true)
  assert.equal(rules.key, 'rules')
  assert.match(rules.en, /Temporary/)
  assert.match(rules.detailEn, /cleared on exit/i)
  assert.equal(feedbackTaskForStage('document', 'shortlist'), 'knowledge')
  assert.equal(feedbackTaskForStage('draft', 'opportunity'), 'review')
  assert.equal(feedbackTaskForStage('meeting', 'followup'), 'operations')
  assert.equal(feedbackTaskForStage('home', 'profile'), 'setup')
  assert.equal(feedbackTaskForStage('home', 'opportunity'), 'operations')
  assert.equal(feedbackTaskForStage('clarify', undefined), 'overall')
})

test('pilot event storage only keeps allowlisted workflow metadata', () => {
  const events = appendPilotEvent([], {
    name: 'chat.sent', outcome: 'blocked', mode: 'simulation', stage: 'draft', code: 'privacy',
    durationMs: 1234.6, text: 'PRIVATE buyer message', subject: 'PRIVATE subject', buyerName: 'Secret Co',
  })
  assert.equal(events.length, 1)
  assert.equal(events[0].name, 'chat.sent')
  assert.equal(events[0].outcome, 'blocked')
  assert.equal(events[0].code, 'privacy')
  assert.equal(events[0].durationMs, 1235)
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE|Secret Co/)
  assert.equal(appendPilotEvent(events, { name: 'not.allowlisted' }).length, 1)
  assert.equal(sanitizePilotEvent({ name: 'chat.sent', code: 'not-a-code', confidence: 99 })?.code, undefined)

  const loaded = loadPilotEvents(JSON.stringify([
    { id: 'e1', at: '2026-12-17T00:00:00Z', name: 'path.step', step: 'draft', outcome: 'ok',
      message: 'PRIVATE text', body: 'PRIVATE body' },
    { id: 'bad', name: 'unknown.event' },
  ]))
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].step, 'draft')
  assert.doesNotMatch(JSON.stringify(loaded), /PRIVATE/)
  assert.deepEqual(loadPilotEvents('{bad json'), [])

  let bulk = []
  const started = performance.now()
  for (let index = 0; index < MAX_PILOT_EVENTS + 50; index++) {
    bulk = appendPilotEvent(bulk, {
      name: 'chat.sent', outcome: index % 7 === 0 ? 'blocked' : 'ok',
      code: index % 7 === 0 ? 'privacy' : undefined, durationMs: index, count: index,
    })
  }
  assert.equal(bulk.length, MAX_PILOT_EVENTS)
  assert.ok(performance.now() - started < 2000, 'event append stays within the local budget')
  const blockers = summarizeBlockers(bulk)
  assert.ok(blockers.length >= 1)
  assert.equal(blockers[0].name, 'chat.sent')
  assert.equal(blockers[0].code, 'privacy')
  assert.ok(blockers[0].count >= 1)
  assert.equal(serializePilotEvents(loadPilotEvents(serializePilotEvents(bulk))).length > 0, true)
})

test('local feedback fallback validates, strips control characters and stays bounded', () => {
  assert.equal(appendLocalFeedback([], { task: 'unknown', confidence: 4 }).length, 0)
  assert.equal(appendLocalFeedback([], { task: 'setup', confidence: 9 }).length, 0)
  let items = []
  for (let index = 0; index < MAX_LOCAL_FEEDBACK + 12; index++) {
    items = appendLocalFeedback(items, {
      task: index % 2 ? 'review' : 'overall', confidence: (index % 5) + 1,
      friction: `note ${index}\u0000\u0007`,
    })
  }
  assert.equal(items.length, MAX_LOCAL_FEEDBACK)
  assert.doesNotMatch(items.at(-1).friction, /[\u0000-\u0008]/)
  assert.equal(loadLocalFeedback(serializeLocalFeedback(items)).length, MAX_LOCAL_FEEDBACK)
  assert.deepEqual(loadLocalFeedback('not json'), [])
})

test('change summaries report saved workflow changes and ignore pure navigation', () => {
  const archive = {
    version: 1, current: brand.id, lang: 'en',
    rooms: [{
      ...baseRoom, threads: [], documents: [], drafts: [], saved: [],
    }],
    onboarding: { mode: 'clean', profileConfirmed: false },
  }
  const t = (zh, en) => en
  assert.deepEqual(summarizeArchiveChange(archive, JSON.parse(JSON.stringify(archive)), brand.id, t),
    { items: [], kinds: [] })
  const navigated = { ...archive, lang: 'zh', current: brand.id, rooms: [{ ...archive.rooms[0], active: 'other' }] }
  assert.deepEqual(summarizeArchiveChange(archive, navigated, brand.id, t).items, [])

  const changed = JSON.parse(JSON.stringify(archive))
  changed.rooms[0].brand = { ...brand, name: 'Northstar Advisory UK' }
  changed.rooms[0].documents = [doc]
  changed.rooms[0].manual = [realBuyer]
  changed.rooms[0].saved = [{ threadId: 'thread-1', ids: ['buyer-1'], brief }]
  changed.rooms[0].drafts = [{ ...workingDraft, version: 1, threadId: 'thread-1' }]
  changed.rooms[0].opportunities = [deal]
  changed.rooms[0].followups = [followup]
  changed.onboarding = { mode: 'clean', profileConfirmed: true }
  const summary = summarizeArchiveChange(archive, changed, brand.id, t)
  assert.ok(summary.items.length >= 4 && summary.items.length <= 4)
  assert.ok(summary.kinds.includes('profile'))
  assert.ok(summary.kinds.includes('document'))
  assert.ok(summary.kinds.includes('buyer'))
  assert.ok(summary.kinds.includes('shortlist'))
  assert.ok(summary.kinds.includes('draft'))
  assert.ok(summary.kinds.includes('opportunity'))
  assert.ok(summary.kinds.includes('followup'))
  assert.match(summary.items.join(' '), /Updated brand profile/)
  assert.match(summary.items.join(' '), /Added 1 brand document/)
  assert.doesNotMatch(summary.items.join(' '), /Golden Resources|Northstar Advisory UK|Harbour Foods/)
  assert.match(summarizeArchiveChange(archive, changed, brand.id, (zh) => zh).items.join(' '), /更新品牌檔案/)
})

test('long-session state stays inside the client performance budget and snapshots restore', () => {
  const threads = Array.from({ length: 60 }, (_, index) => ({
    ...citedThread, id: `thread-${index}`, title: `Thread ${index}`,
    log: Array.from({ length: 18 }, (__, turn) => ({
      by: turn % 2 ? 'assistant' : 'user', text: `Message ${turn}`,
      ...(turn === 17 ? { citations: citedThread.log[0].citations } : {}),
    })),
    ...(index === 0 ? { working: workingDraft } : {}),
  }))
  const documents = Array.from({ length: 40 }, (_, index) => ({ ...doc, id: `doc-${index}`, name: `brief-${index}.md` }))
  const drafts = Array.from({ length: 80 }, (_, index) => ({
    ...workingDraft, id: `draft-${index}`, version: index + 1, threadId: 'thread-0',
  }))
  const opportunities = Array.from({ length: 40 }, (_, index) => ({
    ...deal, id: `deal-${index}`, name: `Opportunity ${index}`,
  }))
  const followups = Array.from({ length: 120 }, (_, index) => ({
    ...followup, id: `follow-${index}`, dealId: `deal-${index % 40}`,
  }))
  const room = {
    ...baseRoom, manual: [realBuyer, secondBuyer], documents, threads, drafts,
    saved: [{ threadId: 'thread-0', ids: ['buyer-1', 'buyer-2'], brief }],
    opportunities, followups,
  }
  const before = {
    version: 1, current: brand.id, lang: 'en', onboarding: { mode: 'clean', profileConfirmed: true },
    rooms: [room],
  }
  const started = performance.now()
  const path = pilotPath(room, before.onboarding, [realBuyer, secondBuyer])
  const summary = summarizeArchiveChange(before, {
    ...before, rooms: [{ ...room, opportunities: [deal, ...opportunities] }],
  }, brand.id, (zh, en) => en)
  assert.ok(performance.now() - started < 250, 'pilot path and change summary stay within budget')
  assert.equal(path.complete, true)
  assert.ok(path.steps.find(step => step.id === 'document').count >= 40)
  assert.ok(summary.items.length > 0)

  const restored = JSON.parse(JSON.stringify(before))
  assert.deepEqual(restored, before)
  assert.equal(pilotPath(restored.rooms[0], restored.onboarding, [realBuyer, secondBuyer]).complete, true)
  assert.deepEqual(summarizeArchiveChange(before, restored, brand.id, (zh, en) => en),
    { items: [], kinds: [] })
})
