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

const { historyFor } = await import('../features/live/conversation/guided/history.ts')
const { createSession, observeSession } = await import('../features/live/conversation/guided/pilot-session.ts')

const brief = { product: 'Forecast model', market: 'UK', count: 1, email: true, language: 'en', revision: 1 }
const blockedThread = reason => ({
  id: 'blocked-thread', title: '', compose: '', stage: 'blocked', brief, previous: [],
  selected: [], source: false, log: [], blockedBy: reason,
})
const blockedCopy = (reason, lang = 'en') => historyFor(blockedThread(reason), lang, []).log.at(-1)?.text

test('blocked replies distinguish writing, eligibility, access, language and stale evidence', () => {
  assert.equal(blockedCopy('writing'), 'A safe response could not be prepared.')
  assert.equal(blockedCopy('eligibility'), 'Buyer review is required before drafting.')
  assert.equal(blockedCopy('access'), 'Comparison is available, but drafting needs permission.')
  assert.equal(blockedCopy('language'), 'No approved answer in this language yet.')
  assert.equal(blockedCopy('stale'), 'The selected evidence changed. Ask again to use the current version.')
  assert.equal(blockedCopy('writing', 'zh'), '未能安全地準備回覆。')
  assert.equal(blockedCopy('eligibility', 'zh'), '要先核對買家資格。')
  assert.equal(blockedCopy('access', 'zh'), '可以比較買家，但未有起草權限。')
  assert.equal(blockedCopy(undefined), 'No email was sent.')
})

test('recovery stays unobserved until a recovery event exists, even when saved work remains', () => {
  const start = new Date('2026-12-17T09:00:00Z')
  const session = createSession('QA dry run', start)
  const brand = {
    id: 'northstar', name: 'Northstar Advisory', project: 'UK', product: 'Forecast model', market: 'UK',
    positioning: '', criteria: '', tone: '', exclusions: '', playbook: 'services',
  }
  const room = {
    brand, enabled: true, memories: [], threads: [], documents: [], manual: [],
    drafts: [{ id: 'draft-1', buyerId: 'b1', brandId: brand.id, subject: 'Test', body: 'Body' }],
    saved: [], opportunities: [], followups: [],
  }
  const preservedOnly = observeSession(session, { room, events: [], buyers: [] }, start)
  assert.equal(preservedOnly.tasks.find(task => task.id === 'recovery').signalAt, undefined)
  const undoEvent = {
    id: 'event-1', at: new Date(start.getTime() + 1000).toISOString(), name: 'change.undone', outcome: 'ok',
  }
  const withUndo = observeSession(session, { room, events: [undoEvent], buyers: [] }, start)
  assert.equal(withUndo.tasks.find(task => task.id === 'recovery').signalAt, start.toISOString())
})
