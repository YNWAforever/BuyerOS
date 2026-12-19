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

const {
  BENCHMARK_CASE_COUNT, BENCHMARK_CASE_DEFINITIONS, BENCHMARK_CATEGORIES, runPilotBenchmark,
} = await import('../features/live/conversation/guided/pilot-benchmark.ts')
const {
  appendSessionHistory, createSession, finishSession, humanAttestation, loadSession, loadSessionHistory, observeSession,
  recordTaskResult, sanitizeSession, sanitizeSessionSummary, selectTask, serializeSession,
  serializeSessionHistory, CORE_PATH_TASK_IDS, SESSION_TASK_DEFINITIONS, SESSION_TASK_IDS,
  summarizeSession, taskElapsed,
} = await import('../features/live/conversation/guided/pilot-session.ts')
const {
  cohortRowStatus, evaluatePilotCohort, loadScorecards, pilotKitReport, serializeScorecards,
  PILOT_ROSTER, PILOT_SESSION_MINUTES, PILOT_TIMED_SECTIONS, sanitizeScorecards, scorecardCsv,
  taskScriptMarkdown, TASK_TIME_BOX, updateScorecard,
} = await import('../features/live/conversation/guided/pilot-cohort.ts')
const { DEMO_BUYER_ID } = await import('../features/live/conversation/guided/model.ts')

test('offline benchmark covers all five packs and required categories with zero model calls', () => {
  assert.equal(BENCHMARK_CASE_COUNT, 24)
  assert.equal(BENCHMARK_CASE_DEFINITIONS.length, 24)
  for (const base of ['wholesale', 'services', 'partnership', 'agency', 'saas']) {
    for (const lang of ['en', 'zh']) {
      assert.ok(BENCHMARK_CASE_DEFINITIONS.some(item =>
        item.category === 'planner' && item.base === base && item.lang === lang), `${base}-${lang}`)
    }
  }
  for (const category of BENCHMARK_CATEGORIES) {
    assert.ok(BENCHMARK_CASE_DEFINITIONS.some(item => item.category === category), category)
  }
  assert.equal(new Set(BENCHMARK_CASE_DEFINITIONS.map(item => item.id)).size, 24)
  const report = runPilotBenchmark(new Date('2026-12-17T09:00:00Z'))
  assert.equal(report.format, 'studio-pilot-benchmark-v1')
  assert.equal(report.mode, 'offline')
  assert.equal(report.modelCalls, 0)
  assert.equal(report.total, 24)
  assert.equal(report.passed, 24, JSON.stringify(report.cases.filter(item => !item.passed), null, 2))
  assert.equal(report.failed, 0)
  assert.equal(report.percent, 100)
  assert.equal(report.ranAt, '2026-12-17T09:00:00.000Z')
  assert.equal(report.cases.length, 24)
  assert.equal(report.categories.reduce((sum, row) => sum + row.total, 0), 24)
})

test('session lifecycle tracks per-task elapsed time, assistance, issues and auto-advance', () => {
  const start = new Date('2026-12-17T09:00:00Z')
  let session = createSession('  Dry run\u0000\u0007  ', start)
  assert.equal(session.label, 'Dry run')
  assert.equal(session.tasks.length, SESSION_TASK_IDS.length)
  assert.equal(session.tasks.every(task => task.status === 'pending'), true)

  session = selectTask(session, 'sourced_answer', start)
  assert.equal(session.current, 'sourced_answer')
  assert.equal(session.tasks.find(task => task.id === 'sourced_answer').status, 'active')

  const minuteLater = new Date('2026-12-17T09:01:00Z')
  session = recordTaskResult(session, 'sourced_answer', {
    assistance: 'unaided', note: '  Reviewer opened citation.  ', issue: 'none',
  }, minuteLater)
  const sourced = session.tasks.find(task => task.id === 'sourced_answer')
  assert.equal(sourced.status, 'done')
  assert.equal(sourced.elapsedMs, 60000)
  assert.equal(sourced.assistance, 'unaided')
  assert.equal(sourced.note, 'Reviewer opened citation.')
  assert.equal(session.current, 'shortlist')
  assert.equal(session.tasks.find(task => task.id === 'shortlist').status, 'active')

  const twoMinutes = new Date('2026-12-17T09:02:00Z')
  session = selectTask(session, 'draft', twoMinutes)
  assert.equal(session.current, 'draft')
  assert.equal(session.tasks.find(task => task.id === 'shortlist').status, 'pending')
  assert.equal(session.tasks.find(task => task.id === 'shortlist').elapsedMs, 60000)
  assert.equal(session.tasks.find(task => task.id === 'draft').status, 'active')

  const threeMinutes = new Date('2026-12-17T09:03:00Z')
  session = recordTaskResult(session, 'shortlist', {
    assistance: 'hinted', note: 'Needed the save button pointed out.', issue: 'p2',
  }, threeMinutes, { autoAdvance: false })
  assert.equal(session.tasks.find(task => task.id === 'shortlist').assistance, 'hinted')
  assert.equal(session.tasks.find(task => task.id === 'draft').elapsedMs, 60000)
  assert.equal(session.tasks.find(task => task.id === 'draft').status, 'pending')

  const fourMinutes = new Date('2026-12-17T09:04:00Z')
  session = recordTaskResult(session, 'draft', { assistance: 'not_completed', issue: 'p1' }, fourMinutes)
  assert.equal(session.tasks.find(task => task.id === 'draft').status, 'done')

  const ended = finishSession(session, new Date('2026-12-17T09:05:00Z'))
  assert.equal(ended.endedAt, '2026-12-17T09:05:00.000Z')
  assert.equal(ended.current, undefined)
  const summary = summarizeSession(ended, new Date('2026-12-17T10:00:00Z'))
  assert.equal(summary.durationMs, 300000)
  assert.equal(summary.total, 7)
  assert.equal(summary.recorded, 3)
  assert.equal(summary.completed, 2)
  assert.equal(summary.unaided, 1)
  assert.equal(summary.hinted, 1)
  assert.equal(summary.assisted, 0)
  assert.equal(summary.notCompleted, 1)
  assert.equal(summary.medianTaskMs, 60000)
  assert.deepEqual(summary.issues, { p0: 0, p1: 1, p2: 1, p3: 0 })

  const history = appendSessionHistory([], summary)
  assert.equal(history.length, 1)
  assert.equal(appendSessionHistory(history, summary).length, 1, 'replacing a summary does not duplicate history')
  for (let index = 0; index < 25; index++) {
    appendSessionHistory(history, { ...summary, id: `session-${index}` })
  }
  const bounded = Array.from({ length: 30 }, (_, index) => ({ ...summary, id: `session-${index}` }))
    .reduce((items, row) => appendSessionHistory(items, row), [])
  assert.equal(bounded.length, 20)
  assert.equal(loadSessionHistory(serializeSessionHistory(bounded)).length, 20)
})

test('session persistence sanitizes input, validates task ids and restores safely', () => {
  const start = new Date('2026-12-17T09:00:00Z')
  let session = createSession('Facilitator dry run', start)
  session = selectTask(session, 'sourced_answer', start)
  session = recordTaskResult(session, 'sourced_answer', { assistance: 'unaided', note: 'ok\u0000' },
    new Date('2026-12-17T09:00:22Z'))
  const raw = JSON.parse(serializeSession(session))
  assert.equal(raw.tasks.length, 7)
  assert.equal(raw.tasks.find(task => task.id === 'sourced_answer').note, 'ok')
  const restored = loadSession(serializeSession(session))
  assert.equal(restored.id, session.id)
  assert.equal(restored.tasks.find(task => task.id === 'source_answer'), undefined)
  assert.equal(restored.tasks.find(task => task.id === 'sourced_answer').assistance, 'unaided')
  assert.equal(restored.tasks.find(task => task.id === 'sourced_answer').elapsedMs, 22000)
  assert.equal(restored.tasks.find(task => task.id === 'shortlist').status, 'active')

  const malformed = sanitizeSession({
    id: 'safe-id', label: 'x'.repeat(100), startedAt: '2026-12-17T09:00:00Z',
    tasks: [
      { id: 'sourced_answer', status: 'done', elapsedMs: 999999999999, assistance: 'unaided', issue: 'bad', note: 'n\u0000' },
      { id: 'injected', status: 'done', assistance: 'unaided' },
      { id: 'shortlist', status: 'active', startedAt: 'not-a-date', assistance: 'bad' },
    ],
    current: 'injected', message: 'PRIVATE content',
  })
  assert.ok(malformed)
  assert.equal(malformed.tasks.length, 7)
  assert.equal(malformed.tasks.find(task => task.id === 'sourced_answer').elapsedMs, 24 * 60 * 60 * 1000)
  assert.equal(malformed.tasks.find(task => task.id === 'sourced_answer').issue, undefined)
  assert.equal(malformed.tasks.some(task => task.id === 'injected'), false)
  assert.equal(JSON.stringify(malformed).includes('PRIVATE'), false)
  assert.equal(loadSession('{bad json'), undefined)
  assert.deepEqual(loadSessionHistory('not-json'), [])
})

test('automatic task signals observe workflow effects and reject demo-only progress', () => {
  const start = new Date('2026-12-17T09:00:00Z')
  const baseSession = createSession('Dry run', start)
  const baseRoom = {
    brand: {
      id: 'northstar', name: 'Northstar Advisory', project: 'UK', product: 'Forecast model', market: 'UK',
      positioning: 'Advisory', criteria: 'COOs', tone: 'Clear', exclusions: '', playbook: 'services',
    },
    enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [],
    documents: [], opportunities: [], followups: [],
  }
  const doc = {
    id: 'doc-1', name: 'brief.md', kind: 'file', sourceType: 'md', date: '2026-12-17', version: 1,
    characters: 40, chunks: [{ id: 'c1', heading: 'Deliverables', text: 'Forecast model.' }],
  }
  const buyers = [
    { id: 'b1', name: 'Harbour Foods', channel: 'w', region: { en: 'UK', zh: '英國' },
      signal: { en: 'x', zh: 'x' }, question: { en: 'x', zh: 'x' }, date: '2026-12-17', eligibility: 'accepted', version: 1 },
    { id: 'b2', name: 'Contoso Retail', channel: 'r', region: { en: 'UK', zh: '英國' },
      signal: { en: 'x', zh: 'x' }, question: { en: 'x', zh: 'x' }, date: '2026-12-17', eligibility: 'accepted', version: 1 },
  ]
  const thread = {
    id: 'thread-1', stage: 'document', compose: '', title: 'Ask', previous: [], selected: [], source: true,
    sourceIds: ['doc-1'], brief: { product: 'Forecast model', market: 'UK', count: 2, email: true, language: 'en', revision: 1 },
    log: [{ by: 'assistant', text: 'Answer', citations: [{ docId: 'doc-1', docName: 'brief.md', sourceType: 'md', chunkId: 'c1', excerpt: 'Forecast model.' }] }],
  }
  const room = { ...baseRoom, documents: [doc], threads: [thread], manual: buyers }
  const observed = observeSession(baseSession, { room, events: [], buyers }, start)
  assert.equal(observed.tasks.find(task => task.id === 'sourced_answer').signalAt, start.toISOString())
  assert.equal(observed.tasks.find(task => task.id === 'shortlist').signalAt, undefined)
  assert.equal(taskElapsed(observed.tasks.find(task => task.id === 'sourced_answer'), start), 0)

  const demoRoom = {
    ...baseRoom,
    manual: [{ ...buyers[0], id: DEMO_BUYER_ID, name: 'Demo buyer' }],
    threads: [{ ...thread, stage: 'shortlist', selected: [DEMO_BUYER_ID] }],
  }
  const sampleObserved = observeSession(baseSession, { room: demoRoom, events: [], buyers: [] }, start)
  assert.equal(sampleObserved.tasks.find(task => task.id === 'shortlist').signalAt, undefined)
})

function sessionFor(participantId, startIso, taskSeconds, assistanceByTask = {}, issueByTask = {}) {
  const start = new Date(startIso)
  const attested = /^P0[1-5]$/.test(participantId)
  let session = createSession(`${participantId} slot`, start, attested ? participantId : undefined, attested ? {
    provenance: 'human', attestation: humanAttestation(participantId, start), brandId: ({P01:'brand-2601-0001',P02:'brand-2601-0002',P03:'brand-2601-0003',P04:'brand-2601-0004',P05:'brand-2601-0005'})[participantId],
  } : { provenance: 'qa_dry_run' })
  let cursor = start.getTime()
  for (const taskId of SESSION_TASK_IDS) {
    session = selectTask(session, taskId, new Date(cursor))
    cursor += (taskSeconds[taskId] ?? 60) * 1000
    session = recordTaskResult(session, taskId, {
      assistance: assistanceByTask[taskId] ?? 'unaided',
      issue: issueByTask[taskId] ?? 'none',
    }, new Date(cursor), { autoAdvance: false })
  }
  session = finishSession(session, new Date(cursor))
  return { session, summary: summarizeSession(session, new Date(cursor)) }
}

function coreSummary(participantId, startIso, coreSeconds, options = {}) {
  const perTask = Math.floor(coreSeconds / CORE_PATH_TASK_IDS.length)
  const taskSeconds = Object.fromEntries(CORE_PATH_TASK_IDS.map((id, index) => [id,
    index === CORE_PATH_TASK_IDS.length - 1 ? coreSeconds - perTask * (CORE_PATH_TASK_IDS.length - 1) : perTask]))
  for (const id of ['buyer_switch', 'recovery']) taskSeconds[id] = 60
  return sessionFor(participantId, startIso, taskSeconds, options.assistance ?? {}, options.issues ?? {}).summary
}

test('session summaries separate the five-step core path and preserve millisecond timing after reload', () => {
  const { summary } = sessionFor('P01', '2026-12-17T09:00:00Z', {
    sourced_answer: 60, shortlist: 60, draft: 120, opportunity: 60, followup: 60,
    buyer_switch: 180, recovery: 120,
  }, { shortlist: 'hinted', buyer_switch: 'not_completed' })
  assert.equal(summary.recorded, 7)
  assert.equal(summary.completed, 6)
  assert.equal(summary.notCompleted, 1)
  assert.equal(summary.durationMs, 11 * 60 * 1000)
  assert.equal(summary.medianTaskMs, 60 * 1000)
  assert.equal(summary.coreTotal, 5)
  assert.equal(summary.coreRecorded, 5)
  assert.equal(summary.coreCompleted, 5)
  assert.equal(summary.coreUnaided, 4)
  assert.equal(summary.coreElapsedMs, 6 * 60 * 1000)

  const restored = loadSessionHistory(serializeSessionHistory([summary]))[0]
  assert.equal(restored.durationMs, 11 * 60 * 1000)
  assert.equal(restored.medianTaskMs, 60 * 1000)
  assert.equal(restored.coreElapsedMs, 6 * 60 * 1000)
  assert.equal(restored.coreUnaided, 4)

  const clamped = sanitizeSessionSummary({ ...summary, durationMs: 999999999999, medianTaskMs: 999999999999, coreElapsedMs: 999999999999 })
  assert.equal(clamped.durationMs, 24 * 60 * 60 * 1000)
  assert.equal(clamped.medianTaskMs, 24 * 60 * 60 * 1000)
  assert.equal(clamped.coreElapsedMs, 24 * 60 * 60 * 1000)

  const legacy = sanitizeSessionSummary({
    ...summary, coreTotal: undefined, coreRecorded: undefined, coreCompleted: undefined, coreUnaided: undefined, coreElapsedMs: undefined,
  })
  assert.equal(legacy.coreTotal, 5)
  assert.equal(legacy.coreRecorded, 0)
  assert.equal(legacy.coreCompleted, 0)
  assert.equal(legacy.coreUnaided, 0)

  assert.equal(createSession('x', new Date('2026-12-17T09:00:00Z'), 'P01').participantId, 'P01')
  assert.equal(createSession('x', new Date('2026-12-17T09:00:00Z'), 'P06').participantId, undefined)
  assert.equal(createSession('x', new Date('2026-12-17T09:00:00Z'), 'willy').participantId, undefined)
  assert.equal(sanitizeSession({ id: 's', label: 'x', startedAt: '2026-12-17T09:00:00Z', participantId: 'P99' }).participantId, undefined)
  assert.equal(sanitizeSessionSummary({ ...summary, participantId: 'P99' }).participantId, undefined)
})

test('pilot cohort gates follow the five-person core-path criteria and retain prior critical incidents', () => {
  assert.equal(PILOT_ROSTER.length, 5)
  assert.deepEqual(PILOT_ROSTER.map(item => item.id), ['P01', 'P02', 'P03', 'P04', 'P05'])
  assert.equal(PILOT_SESSION_MINUTES, 45)
  assert.equal(PILOT_TIMED_SECTIONS.reduce((sum, section) => sum + section.minutes, 0), 45)
  assert.equal(PILOT_TIMED_SECTIONS.find(section => section.id === 'tasks').minutes, 27)
  assert.equal(Object.values(TASK_TIME_BOX).reduce((sum, minutes) => sum + minutes, 0), 27)
  assert.equal(CORE_PATH_TASK_IDS.length, 5)

  const summaries = [
    coreSummary('P01', '2026-12-17T09:00:00Z', 4 * 60),
    coreSummary('P02', '2026-12-17T09:10:00Z', 5 * 60),
    coreSummary('P03', '2026-12-17T09:20:00Z', 6 * 60),
    coreSummary('P04', '2026-12-17T09:30:00Z', 9 * 60),
    coreSummary('P05', '2026-12-17T09:40:00Z', 12 * 60, { assistance: { draft: 'hinted' } }),
  ]
  const cards = PILOT_ROSTER.map((participant, index) => ({
    participantId: participant.id, sessionId: summaries[index].id,
    accuracy: 4, isolation: 4, preservation: 4, confidence: index === 4 ? 5 : 4,
  }))
  const ready = evaluatePilotCohort(summaries, cards)
  assert.equal(ready.status, 'ready')
  assert.equal(ready.run, 5)
  assert.equal(ready.completed, 5)
  assert.equal(ready.coreCompleted, 5)
  assert.equal(ready.coreUnaided, 4)
  assert.equal(ready.medianCoreMs, 6 * 60 * 1000)
  assert.equal(ready.scorecardsComplete, 5)
  assert.equal(ready.averages.confidence, 4.2)
  assert.deepEqual(ready.gates.map(gate => [gate.key, gate.passed]), [
    ['run', true], ['unaided', true], ['time', true], ['safety', true], ['ratings', true],
  ])

  // Four of five slots are not enough; the run and scorecard gates stay open.
  const short = evaluatePilotCohort(summaries.slice(0, 4), cards.slice(0, 4))
  assert.equal(short.status, 'in_progress')
  assert.equal(short.gates.find(gate => gate.key === 'run').passed, false)
  assert.equal(short.gates.find(gate => gate.key === 'unaided').passed, true)
  assert.equal(short.gates.find(gate => gate.key === 'time').passed, true)
  assert.equal(short.gates.find(gate => gate.key === 'safety').passed, false)
  assert.equal(short.gates.find(gate => gate.key === 'ratings').passed, false)

  // Only three unaided core paths is below the 4/5 target even with every session recorded.
  const threeUnaided = evaluatePilotCohort([
    summaries[0], summaries[1], summaries[2],
    { ...summaries[3], coreUnaided: 4 },
    summaries[4],
  ], cards)
  assert.equal(threeUnaided.run, 5)
  assert.equal(threeUnaided.coreUnaided, 3)
  assert.equal(threeUnaided.gates.find(gate => gate.key === 'unaided').passed, false)
  assert.equal(threeUnaided.status, 'in_progress')

  // A single high rating must not turn the cohort averages into a pass.
  const single = evaluatePilotCohort([summaries[0]], [{ ...cards[0], accuracy: 5, isolation: 5, preservation: 5, confidence: 5 }])
  assert.equal(single.status, 'in_progress')
  assert.equal(single.averages.confidence, 5)
  assert.equal(single.scorecardsComplete, 1)
  assert.equal(single.gates.find(gate => gate.key === 'ratings').passed, false)

  // The median core path over 10:00 fails the time gate.
  const slow = [
    coreSummary('P01', '2026-12-17T11:00:00Z', 11 * 60),
    coreSummary('P02', '2026-12-17T11:10:00Z', 12 * 60),
    coreSummary('P03', '2026-12-17T11:20:00Z', 13 * 60),
    coreSummary('P04', '2026-12-17T11:30:00Z', 14 * 60),
    coreSummary('P05', '2026-12-17T11:40:00Z', 15 * 60),
  ]
  const slowEvaluation = evaluatePilotCohort(slow, cards)
  assert.equal(slowEvaluation.gates.find(gate => gate.key === 'time').passed, false)
  assert.equal(slowEvaluation.status, 'in_progress')

  // Re-running P01 cleanly must keep the earlier P1 incident and its old scorecard separate.
  const earlierWithP1 = { ...summaries[0], id: 'p01-first', issues: { ...summaries[0].issues, p1: 1 } }
  const rerun = { ...coreSummary('P01', '2026-12-18T09:00:00Z', 4 * 60), id: 'p01-rerun' }
  const afterRerun = evaluatePilotCohort([rerun, earlierWithP1, ...summaries.slice(1)], cards)
  assert.equal(afterRerun.run, 5)
  assert.equal(afterRerun.criticalIssues, 1)
  assert.equal(afterRerun.priorCriticalIssues, 1)
  assert.equal(afterRerun.status, 'blocked')
  assert.equal(afterRerun.scorecardsComplete, 4)
  const p01 = afterRerun.rows.find(row => row.participant.id === 'P01')
  assert.equal(p01.summary.id, 'p01-rerun')
  assert.equal(p01.attempts, 2)
  assert.equal(p01.priorCriticalIssues, 1)
  assert.equal(p01.scorecard, undefined)
  assert.equal(cohortRowStatus(afterRerun.rows[1]), 'completed')
  const safety = afterRerun.gates.find(gate => gate.key === 'safety')
  assert.equal(safety.passed, false)
  assert.match(safety.detail.en, /earlier attempts/)

  // Re-scoring the new attempt updates the scorecard but cannot clear the retained incident.
  const rescored = updateScorecard(cards, 'P01', { accuracy: 4, isolation: 4, preservation: 4, confidence: 4 },
    new Date('2026-12-18T10:00:00Z'), 'p01-rerun')
  const afterRescore = evaluatePilotCohort([rerun, earlierWithP1, ...summaries.slice(1)], rescored)
  assert.equal(afterRescore.scorecardsComplete, 5)
  assert.equal(afterRescore.status, 'blocked')
  assert.equal(afterRescore.rows[0].scorecard.sessionId, 'p01-rerun')

  // Unlabeled dry runs never count toward the five-person cohort.
  const dryRun = sessionFor('', '2026-12-18T12:00:00Z', {}).summary
  assert.equal(dryRun.participantId, undefined)
  const withDryRun = evaluatePilotCohort([dryRun, summaries[0]], [])
  assert.equal(withDryRun.run, 1)
  assert.equal(withDryRun.rows.filter(row => row.summary).length, 1)

  // Active and partial slots are visible and cannot be confused with completed sessions.
  const activeRow = evaluatePilotCohort([summaries[0]], [], {
    id: 'live', label: 'P01 slot', participantId: 'P01', startedAt: '2026-12-18T13:00:00Z', tasks: [],
  })
  assert.equal(cohortRowStatus(activeRow.rows[0]), 'in_progress')
  assert.equal(activeRow.rows[0].active, true)
  assert.equal(cohortRowStatus(evaluatePilotCohort([], []).rows[0]), 'not_started')
  assert.equal(cohortRowStatus({
    participant: PILOT_ROSTER[0], summary: { ...summaries[0], recorded: 3, total: 7 },
    attempts: 1, priorCriticalIssues: 0, active: false,
  }), 'partial')
})

test('task script and scorecard exports keep five rows, 45 minutes and formula-safe notes', () => {
  const empty = evaluatePilotCohort([], [])
  assert.equal(empty.status, 'empty')
  assert.equal(empty.rows.length, 5)
  assert.equal(empty.gates.every(gate => gate.passed === false), true)

  const md = taskScriptMarkdown()
  assert.match(md, /codes P01–P05/)
  assert.match(md, /= 45 min/)
  assert.match(md, /0 model calls \(no Go or other provider calls\)/)
  assert.match(md, /At least 4\/5 complete the five-step core path unaided/)
  assert.match(md, /Core path \/ 核心流程/)
  assert.match(md, /Supporting check \/ 輔助檢查/)
  assert.match(md, /P0\/P1 findings block until fixed and retested on a later attempt; original incidents stay on record/)
  assert.match(md, /Automated acceptance runs are preparation, not human-pilot evidence/)
  for (const participant of PILOT_ROSTER) assert.ok(md.includes(participant.sessionLabel))
  for (const taskId of SESSION_TASK_IDS) {
    assert.ok(md.includes(`Prompt EN: ${SESSION_TASK_DEFINITIONS[taskId].prompt.en}`))
  }

  function parseCsvLine(line) {
    const cells = []
    let value = ''
    let quoted = false
    for (let index = 0; index < line.length; index++) {
      const char = line[index]
      if (quoted) {
        if (char === '"') {
          if (line[index + 1] === '"') { value += '"'; index++ } else quoted = false
        } else value += char
      } else if (char === '"') quoted = true
      else if (char === ',') { cells.push(value); value = '' }
      else value += char
    }
    cells.push(value)
    return cells
  }

  const summary = { ...coreSummary('P01', '2026-12-17T09:00:00Z', 4 * 60), id: 'session-p01' }
  const scored = updateScorecard([], 'P01', {
    accuracy: 4, isolation: 4, preservation: 4, confidence: 4, notes: '=HYPERLINK("http://example.test")',
  }, new Date('2026-12-17T09:30:00Z'), 'session-p01')
  const evaluation = evaluatePilotCohort([summary], scored)
  const csv = scorecardCsv(evaluation)
  const lines = csv.trim().split('\r\n')
  assert.equal(lines.length, 6)
  assert.match(lines[0], /^participant,.*core_completed,core_unaided,.*prior_critical_issues,accuracy,isolation,preservation,confidence,notes$/)
  assert.ok(lines[1].includes(`"'=HYPERLINK(""http://example.test"")"`))
  const header = parseCsvLine(lines[0])
  const first = parseCsvLine(lines[1])
  const second = parseCsvLine(lines[2])
  assert.equal(first.length, header.length)
  assert.equal(second.length, header.length)
  assert.equal(first[header.indexOf('participant')], 'P01')
  assert.equal(first[header.indexOf('core_unaided')], '5')
  assert.equal(first[header.indexOf('accuracy')], '4')
  assert.equal(first[header.indexOf('notes')], `'=HYPERLINK("http://example.test")`)
  assert.equal(second[header.indexOf('status')], 'not_started')
  assert.equal(second[header.indexOf('attempts')], '0')
  assert.equal(second[header.indexOf('confidence')], '')
  assert.equal(lines.slice(1).map(line => parseCsvLine(line)[0]).join(','), 'P01,P02,P03,P04,P05')

  // Sanitizers restrict codes to the five-person roster and keep session binding on reload.
  const sanitized = sanitizeScorecards([
    { participantId: 'P99', accuracy: 5 },
    { participantId: 'P01', accuracy: 9, notes: '  ok  ' },
    { participantId: 'P01', sessionId: 'session-p01', accuracy: 4, isolation: 4, notes: 'Formula = kept as text' },
  ])
  assert.deepEqual(sanitized.map(card => card.participantId), ['P01'])
  assert.equal(sanitized[0].sessionId, 'session-p01')
  assert.equal(sanitized[0].accuracy, 4)
  assert.equal(sanitized[0].isolation, 4)
  assert.equal(loadScorecards(serializeScorecards(sanitized))[0].sessionId, 'session-p01')
  assert.deepEqual(loadScorecards('bad-json'), [])

  let cards = updateScorecard([], 'P01', { accuracy: 4, isolation: 3, notes: 'Need hint' },
    new Date('2026-12-17T09:00:00Z'), 'session-1')
  assert.equal(cards[0].sessionId, 'session-1')
  cards = updateScorecard(cards, 'P01', { accuracy: undefined }, new Date('2026-12-17T09:05:00Z'), 'session-1')
  assert.equal(cards[0].accuracy, undefined)
  assert.equal(cards[0].isolation, 3)
  assert.equal(cards[0].notes, 'Need hint')
  cards = updateScorecard(cards, 'P01', { accuracy: 5 }, new Date('2026-12-17T09:06:00Z'), 'session-2')
  assert.equal(cards[0].sessionId, 'session-2')
  assert.equal(cards[0].accuracy, 5)
  assert.equal(cards[0].isolation, undefined)
  assert.equal(cards[0].notes, undefined)
  assert.deepEqual(updateScorecard(cards, 'P99', { accuracy: 5 }), cards)

  const summaryForKit = { ...coreSummary('P02', '2026-12-17T10:00:00Z', 5 * 60), id: 'session-p02' }
  const kit = pilotKitReport(
    evaluatePilotCohort([summary, summaryForKit], []),
    [sessionFor('', '2026-12-18T12:00:00Z', {}).summary, summary, summaryForKit],
    new Date('2026-12-17T12:00:00Z'),
  )
  assert.equal(kit.format, 'studio-pilot-kit-v1')
  assert.equal(kit.mode, 'simulation')
  assert.equal(kit.providerCalls, 0)
  assert.equal(kit.metrics.run, 2)
  assert.equal(kit.script.sessionMinutes, 45)
  assert.equal(kit.script.tasks.length, 7)
  assert.equal(kit.script.tasks.filter(task => task.corePath).length, 5)
  assert.equal(kit.script.tasks.every(task => typeof task.timeBoxMinutes === 'number'), true)
  assert.equal(kit.sessions.some(item => !item.participantId), false)
})
