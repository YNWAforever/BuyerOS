import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
      return next(specifier + '.ts', context)
    }
    return next(specifier, context)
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
  commitDeal, defaultGapsFor, gapsFor, migrateDealPlaybook, migrateDealsPlaybook, opportunityDraft, questionFor,
  resolvePlaybook, stageLabelFor, stagesFor, strategy,
} = await import('../features/live/conversation/guided/opportunities.ts')
const { cadenceFor, cadenceState } = await import('../features/live/conversation/guided/followup.ts')
const {
  defaultPlaybookDraft, nextPlaybookVersion, playbookDraftFromBrand, playbookDraftIssue, playbookPreview,
  playbookTemplateIssue, publishablePlaybookDraft, playbookDiff, playbookWarnings, playbookImpact,
  migrationPreview, templateFromDraft, playbookDraftFromTemplate, templateExportPayload,
  parsePlaybookTemplateImport,
} = await import('../features/live/conversation/guided/playbook-draft.ts')
const { PlaybookStudio } = await import('../features/live/conversation/guided/settings.tsx')

const buyer = {
  id: 'B1', name: 'Sample Buyer', channel: 'w', region: { en: 'UK', zh: '英國' },
  signal: { en: 'Sample signal', zh: '示例訊號' }, question: { en: '', zh: '' },
  date: '2026-12-16', eligibility: 'accepted', version: 1, unclassified: false,
}
const brand = {
  id: 'northstar', name: 'Northstar Advisory', project: 'UK', market: 'UK', product: 'Advisory',
  positioning: '', criteria: '', tone: '', exclusions: '', playbook: 'wholesale', signature: 'Northstar Team',
}
const event = {
  id: 'e1', date: '2026-12-16T00:00:00Z', kind: 'update', stage: 'identified',
  note: 'Buyer asked for a scoped pilot.', requirements: '', questions: '',
  action: '', timing: '', gaps: ['scope'], topics: [],
}
const baseRoom = {
  brand, enabled: true, memories: [], threads: [], drafts: [], saved: [], manual: [], opportunities: [],
}

function customized(version = 1, overrides = {}) {
  const config = defaultPlaybookDraft('wholesale', 'en')
  config.version = version
  config.name = `Northstar playbook v${version}`
  config.stageLabels.identified = { en: `Lead v${version}`, zh: `線索 v${version}` }
  config.stageGaps.identified = ['scope']
  config.gapQuestions.scope = { en: `What rollout scope matters in v${version}?`, zh: `v${version} 範圍？` }
  config.gapActions.scope = { en: `Confirm rollout scope v${version}`, zh: `確認 v${version} 範圍` }
  config.templates.followup.subject = { en: `Checking in on {opportunity} v${version}`, zh: `跟進{opportunity} v${version}` }
  config.templates.followup.opening = { en: `A short local note about {opportunity}.`, zh: `關於{opportunity}嘅簡短備註。` }
  config.templates.objection.subject = { en: `Reply on scope v${version}`, zh: `範圍回覆 v${version}` }
  config.templates.objection.opening = { en: `Thanks for raising scope v${version}.`, zh: `多謝提出 v${version} 範圍。` }
  config.cadence = config.cadence.map((step, index) => ({
    ...step, afterDays: [0, 2, 6, 12][index],
    goal: { en: `Goal v${version} step ${index + 1}`, zh: `目標 v${version} 第${index + 1}步` },
    question: { en: `Question v${version} step ${index + 1}?`, zh: `v${version} 問題${index + 1}？` },
  }))
  return { ...config, ...overrides }
}

test('default drafts are complete four-turn playbooks for each built-in pack', () => {
  for (const base of ['wholesale', 'services', 'partnership']) {
    const config = defaultPlaybookDraft(base, 'en')
    assert.equal(config.cadence.length, 4)
    assert.deepEqual(config.cadence.map(step => step.step), [1, 2, 3, 4])
    assert.deepEqual(config.visibleStages, stagesFor(base))
    assert.deepEqual(gapsFor(config), gapsFor(base))
    assert.equal(playbookDraftIssue(config), null)
    assert.equal(playbookTemplateIssue(config), null)
    assert.equal(nextPlaybookVersion({ ...brand, playbookConfig: config }, [config]), 2)
  }
  const services = defaultPlaybookDraft('services', 'en')
  assert.equal(gapsFor(services).includes('format'), false)
  assert.match(questionFor(services, 'scope').en, /out of scope/)
})

test('opportunities pin their version and keep using it after a newer version or rollback', () => {
  const v1 = customized(1)
  const room1 = { ...baseRoom, brand: { ...brand, playbookConfig: v1 }, playbookHistory: [v1] }
  const withDeal = commitDeal(room1, buyer, null, 'Advisory pilot', event)
  const deal = withDeal.opportunities[0]
  assert.equal(deal.playbookVersion, 1)
  assert.equal(resolvePlaybook(withDeal, deal).config.version, 1)

  const v2 = customized(2)
  const room2 = {
    ...withDeal, brand: { ...withDeal.brand, playbookConfig: v2 }, playbookHistory: [v1, v2],
  }
  const resolvedV1 = resolvePlaybook(room2, deal)
  assert.equal(resolvedV1.config.version, 1)
  assert.equal(stageLabelFor('identified', 'en', resolvedV1), 'Lead v1')
  assert.deepEqual(defaultGapsFor(resolvedV1, 'identified'), ['scope'])
  assert.equal(strategy(event, 'en', 'scope', resolvedV1).action, 'Confirm rollout scope v1')
  assert.equal(questionFor(resolvedV1, 'scope').en, 'What rollout scope matters in v1?')
  assert.equal(cadenceFor(resolvedV1)[0].goal.en, 'Goal v1 step 1')
  assert.equal(cadenceState(room2, deal, '2026-12-16').next.goal.en, 'Goal v1 step 1')
  assert.equal(cadenceFor(resolvePlaybook(room2))[0].goal.en, 'Goal v2 step 1')

  // Rollback changes the active selection, not the pinned deal.
  const rolledBack = { ...room2, brand: { ...room2.brand, playbookConfig: v1 } }
  assert.equal(resolvePlaybook(rolledBack, deal).config.version, 1)
  assert.equal(resolvePlaybook(rolledBack).config.version, 1)
  const migrated = migrateDealPlaybook(room2, deal)
  assert.equal(migrated.opportunities[0].playbookVersion, 2)
  assert.deepEqual(migrated.opportunities[0].events, deal.events)
  assert.equal(resolvePlaybook(migrated, migrated.opportunities[0]).config.version, 2)
})

test('legacy opportunities stay built-in until an explicit migration pins the active version', () => {
  const legacyRoom = { ...baseRoom }
  const legacy = { id: 'legacy', buyerId: 'B1', buyerVersion: 1, brandId: 'northstar', name: 'Legacy', events: [event] }
  const v1 = customized(1)
  const room = {
    ...legacyRoom, opportunities: [legacy], brand: { ...brand, playbookConfig: v1 }, playbookHistory: [v1],
  }
  const resolved = resolvePlaybook(room, legacy)
  assert.equal(resolved.version, undefined)
  assert.equal(stageLabelFor('identified', 'en', resolved), 'Identified')
  assert.equal(cadenceFor(resolved)[0].goal.en, 'Introduction')
  const migrated = migrateDealPlaybook(room, legacy)
  assert.equal(migrated.opportunities[0].playbookVersion, 1)
  assert.deepEqual(migrated.opportunities[0].events, legacy.events)
  assert.equal(playbookDraftFromBrand(room.brand, 'en').version, 1)
})

test('editable opportunity copy uses the pinned template while protecting buyer and signature', () => {
  const v1 = customized(1)
  const deal = {
    id: 'd1', buyerId: buyer.id, buyerVersion: 1, brandId: brand.id, playbookVersion: 1,
    name: 'Advisory pilot', events: [event],
  }
  const room = {
    ...baseRoom, brand: { ...brand, playbookConfig: v1 }, playbookHistory: [v1], opportunities: [deal],
  }
  const draft = opportunityDraft(room, buyer, deal, 'en')
  assert.equal(draft.subject, 'Checking in on Advisory pilot v1')
  assert.match(draft.body, /^Hello Sample Buyer team,/)
  assert.match(draft.body, /A short local note about Advisory pilot\./)
  assert.match(draft.body, /What rollout scope matters in v1\?/)
  assert.match(draft.body, /Best regards,\nNorthstar Team$/)
  assert.doesNotMatch(draft.body, /\{opportunity\}|Golden Resources|Thai rice/i)
})

test('template and cadence validators reject unprotected fields or broken steps', () => {
  const config = customized(1)
  assert.equal(playbookDraftIssue(config), null)
  const unknown = structuredClone(config)
  unknown.templates.followup.subject.en = 'Hello {buyer}'
  assert.equal(playbookTemplateIssue(unknown), 'template_placeholder')
  assert.equal(playbookDraftIssue(unknown), 'template_placeholder')
  const unmatched = structuredClone(config)
  unmatched.templates.objection.opening.zh = '多謝 {'
  assert.equal(playbookTemplateIssue(unmatched), 'template_placeholder')
  const badCadence = structuredClone(config)
  badCadence.cadence[1].afterDays = 0
  assert.equal(playbookDraftIssue(badCadence), 'cadence_days')
  const missingStage = structuredClone(config)
  missingStage.visibleStages = ['identified', 'won']
  assert.equal(playbookDraftIssue(missingStage), 'stages_required')
  const published = publishablePlaybookDraft(config, 3, 'owner-1', '2026-12-16T00:00:00Z')
  assert.equal(published.version, 3)
  assert.equal(published.publishedBy, 'owner-1')
})

test('four-turn local preview reflects custom playbook copy without provider calls or sending', () => {
  const config = customized(2)
  const preview = playbookPreview(config, brand, 'en')
  assert.equal(preview.turns.length, 4)
  assert.deepEqual(preview.turns.map(turn => turn.goal), [
    'Goal v2 step 1', 'Goal v2 step 2', 'Goal v2 step 3', 'Goal v2 step 4',
  ])
  assert.deepEqual(preview.turns.map(turn => turn.question), [
    'Question v2 step 1?', 'Question v2 step 2?', 'Question v2 step 3?', 'Question v2 step 4?',
  ])
  assert.equal(preview.buyerName, 'Demo buyer')
  assert.equal(preview.signature, 'Northstar Team')
  for (const turn of preview.turns) {
    assert.match(turn.followupBody, /^Hello Demo buyer team,/)
    assert.match(turn.followupBody, /Best regards,\nNorthstar Team$/)
    assert.ok(turn.followupSubject.includes('Advisory') || turn.followupSubject.includes('Sample opportunity'))
  }
  assert.equal(preview.objectionSubject, 'Reply on scope v2')
  assert.match(preview.objectionOpening, /Thanks for raising scope v2\./)
})

test('Playbook Studio renders local four-turn preview and restricts publication to owners', () => {
  const v1 = customized(1)
  const activeBrand = { ...brand, playbookConfig: v1 }
  const ownerHtml = renderToStaticMarkup(createElement(PlaybookStudio, {
    lang: 'en', brand: activeBrand, history: [v1], teamRole: 'owner', canWrite: true, actorId: 'owner-1',
    onSavePlaybook() {},
  }))
  assert.match(ownerHtml, /Playbook Studio/)
  assert.match(ownerHtml, /Northstar playbook v1/)
  assert.match(ownerHtml, /Four-turn simulation preview/)
  assert.match(ownerHtml, /Local only · no model call · no email sent/)
  assert.match(ownerHtml, /Goal v1 step 1/)
  assert.match(ownerHtml, /Buyer names, approved signatures/)
  assert.match(ownerHtml, /Publish v2/)
  assert.doesNotMatch(ownerHtml, /bos-playbook-publish[^>]*disabled/)

  const editorHtml = renderToStaticMarkup(createElement(PlaybookStudio, {
    lang: 'en', brand: activeBrand, history: [v1], teamRole: 'editor', canWrite: true, actorId: 'editor-1',
    onSavePlaybook() {},
  }))
  assert.match(editorHtml, /Only the workspace owner can publish or roll back/)
  assert.match(editorHtml, /bos-playbook-publish[^>]*disabled/)
  assert.match(editorHtml, /Roll back to v1|Active/)
})

test('new agency and SaaS starter packs avoid wholesale assumptions', () => {
  for (const base of ['agency', 'saas']) {
    const config = defaultPlaybookDraft(base, 'en')
    assert.equal(config.base, base)
    assert.equal(config.cadence.length, 4)
    assert.equal(gapsFor(config).includes('format'), false)
    assert.equal(playbookDraftIssue(config), null)
    const copy = [
      ...config.cadence.flatMap(item => [item.goal.en, item.question.en]),
      ...Object.values(config.gapQuestions).map(item => item.en),
      ...Object.values(config.gapActions).map(item => item.en),
    ].join(' ').toLowerCase()
    assert.doesNotMatch(copy, /pack size|sample tasting|order volume|rice/)
  }
  assert.match(defaultPlaybookDraft('agency', 'en').summary, /retainer/i)
  assert.match(defaultPlaybookDraft('saas', 'en').summary, /SaaS/i)
  assert.equal(stagesFor('saas').includes('evaluation'), true)
  assert.equal(stagesFor('agency').includes('proposal'), true)
})

test('playbook diff reports section-level changes for proposal review', () => {
  const before = customized(1)
  const after = structuredClone(before)
  after.name = 'Proposed playbook'
  after.stageGaps.identified = ['scope', 'timing']
  after.cadence[1].afterDays = 9
  after.templates.objection.opening.en = 'Thanks for flagging scope on {opportunity}.'
  const diff = playbookDiff(before, after)
  assert.equal(diff.changed, true)
  assert.equal(diff.profileChanged, true)
  assert.deepEqual(diff.stageGapsChanged, ['identified'])
  assert.deepEqual(diff.cadenceChanged, [2])
  assert.deepEqual(diff.templatesChanged, ['objection'])
})

test('template QA warns about banned phrases, claims, language, punctuation and missing token', () => {
  const clean = customized(1)
  assert.deepEqual(playbookWarnings(clean, brand), [])
  const flagged = structuredClone(clean)
  flagged.templates.followup.subject.en = 'Update for {opportunity}'
  flagged.templates.followup.opening.en = 'Guaranteed results for {opportunity}.'
  flagged.gapQuestions.scope.zh = 'English only question?'
  flagged.cadence[0].question.en = 'No question mark here'
  const warnings = playbookWarnings(flagged, { ...brand, bannedPhrases: 'Guarantee', approvedClaims: '' })
  assert.ok(warnings.includes('banned_phrase'))
  assert.ok(warnings.includes('claim_review'))
  assert.ok(warnings.includes('language_mismatch'))
  assert.ok(warnings.includes('question_punctuation'))
  const missing = structuredClone(clean)
  missing.templates.followup.subject.en = 'A generic check-in'
  assert.ok(playbookWarnings(missing, brand).includes('missing_opportunity_token'))
})

test('playbook impact groups opportunities by pinned version and gates small samples', () => {
  const v1 = customized(1)
  const v2 = customized(2)
  const deal = (id, version) => ({
    id, buyerId: 'B1', buyerVersion: 1, brandId: brand.id, name: `Deal ${id}`,
    ...(version === undefined ? {} : { playbookVersion: version }), events: [event],
  })
  const room = {
    ...baseRoom, brand: { ...brand, playbookConfig: v1 }, playbookHistory: [v1, v2],
    opportunities: [deal('a', 1), deal('b', 1), deal('c', 1), deal('d', 2), deal('legacy')],
    followups: [
      { id: 'f1', dealId: 'a', eventId: 'e1', dueDate: '2026-12-16', status: 'done', date: '2026-12-16T00:00:00Z', result: 'replied' },
      { id: 'f2', dealId: 'b', eventId: 'e1', dueDate: '2026-12-16', status: 'done', date: '2026-12-16T00:00:00Z', result: 'no_response' },
      { id: 'f3', dealId: 'c', eventId: 'e1', dueDate: '2026-12-16', status: 'done', date: '2026-12-16T00:00:00Z', result: 'sent' },
      { id: 'f4', dealId: 'd', eventId: 'e1', dueDate: '2026-12-16', status: 'done', date: '2026-12-16T00:00:00Z', result: 'won' },
    ],
  }
  const impact = playbookImpact(room)
  assert.equal(impact.associationOnly, true)
  assert.equal(impact.minimumSample, 3)
  const byVersion = new Map(impact.versions.map(item => [item.version, item]))
  assert.equal(byVersion.get(1).active, true)
  assert.equal(byVersion.get(1).opportunities, 3)
  assert.equal(byVersion.get(1).eligible, true)
  assert.equal(byVersion.get(1).replyRate, 33)
  assert.equal(byVersion.get(2).eligible, false)
  assert.equal(byVersion.get(2).won, 1)
  assert.equal(byVersion.get(null).opportunities, 1)
  assert.doesNotMatch(JSON.stringify(impact), /Sample Buyer|Longdan|Golden/)
})

test('migration assistant previews flags and batch migration changes only pins', () => {
  const v1 = customized(1)
  const v2 = customized(2)
  v2.visibleStages = ['identified', 'contacted', 'discovery', 'proposal', 'negotiation', 'won', 'lost']
  const sampleEvent = { ...event, id: 'e-sample', stage: 'sample', gaps: ['format'] }
  const normalDeal = { id: 'd1', buyerId: 'B1', buyerVersion: 1, brandId: brand.id, playbookVersion: 1, name: 'Normal', events: [event] }
  const hiddenDeal = { id: 'd2', buyerId: 'B1', buyerVersion: 1, brandId: brand.id, playbookVersion: 1, name: 'Hidden stage', events: [sampleEvent] }
  const legacyDeal = { id: 'd3', buyerId: 'B1', buyerVersion: 1, brandId: brand.id, name: 'Legacy', events: [event] }
  const room = {
    ...baseRoom, brand: { ...brand, playbookConfig: v2 }, playbookHistory: [v1, v2],
    opportunities: [normalDeal, hiddenDeal, legacyDeal],
  }
  const preview = migrationPreview(room, 'en')
  assert.equal(preview.targetVersion, 2)
  const hidden = preview.items.find(item => item.dealId === 'd2')
  assert.equal(hidden.eligible, false)
  assert.ok(hidden.flags.includes('stage_hidden'))
  const normal = preview.items.find(item => item.dealId === 'd1')
  assert.equal(normal.eligible, true)
  assert.ok(normal.flags.includes('cadence_changed') && normal.flags.includes('templates_changed'))
  const legacy = preview.items.find(item => item.dealId === 'd3')
  assert.match(legacy.currentLabel, /Built-in/)
  const migrated = migrateDealsPlaybook(room, ['d1', 'd3'])
  assert.equal(migrated.opportunities.find(item => item.id === 'd1').playbookVersion, 2)
  assert.equal(migrated.opportunities.find(item => item.id === 'd3').playbookVersion, 2)
  assert.equal(migrated.opportunities.find(item => item.id === 'd2').playbookVersion, 1)
  assert.deepEqual(migrated.opportunities.find(item => item.id === 'd1').events, normalDeal.events)
  assert.deepEqual(migrated.opportunities.find(item => item.id === 'd3').events, legacyDeal.events)
})

test('workspace templates clone as independent drafts and round-trip JSON', () => {
  const draft = customized(1)
  const template = templateFromDraft(draft, 'Custom starter', 'Reusable summary', 'template-1',
    'owner-1', '2026-12-16T00:00:00Z')
  assert.equal(template.createdBy, 'owner-1')
  assert.equal(template.name, 'Custom starter')
  const payload = templateExportPayload(template)
  const parsed = parsePlaybookTemplateImport(JSON.parse(JSON.stringify(payload)))
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].name, 'Custom starter')
  const cloned = playbookDraftFromTemplate({ ...parsed[0], id: 'template-2', createdBy: 'owner-2',
    createdAt: '2026-12-17T00:00:00Z' }, 'en')
  assert.equal(cloned.templates.followup.subject.en, draft.templates.followup.subject.en)
  cloned.templates.followup.subject.en = 'Changed for brand two {opportunity}'
  assert.equal(template.templates.followup.subject.en, draft.templates.followup.subject.en)
  assert.equal(cloned.version, 1)
  assert.equal('id' in cloned, false)
  assert.equal('createdBy' in cloned, false)
  assert.equal('createdAt' in cloned, false)
  const published = publishablePlaybookDraft(cloned, 1, 'owner-2', '2026-12-17T00:00:00Z')
  assert.equal('id' in published, false)
  assert.equal('createdBy' in published, false)
  assert.throws(() => parsePlaybookTemplateImport({ format: 'wrong', templates: [] }))
})

test('Playbook Studio shows proposals, migration assistant and workspace library states', () => {
  const v1 = customized(1)
  const v2 = customized(2)
  const proposed = structuredClone(v2)
  proposed.name = 'Proposed name'
  proposed.stageGaps.identified = ['scope']
  const template = templateFromDraft(v1, 'Starter template', 'Template summary', 'tpl-1',
    'owner-1', '2026-12-16T00:00:00Z')
  const proposal = {
    id: 'p1', baseVersion: 1, config: proposed, authorId: 'editor-1', authorName: 'Editor',
    createdAt: '2026-12-16T00:00:00Z', note: 'Tighten qualification',
  }
  const room = {
    ...baseRoom, brand: { ...brand, playbookConfig: v1 }, playbookHistory: [v1],
    opportunities: [{ id: 'd1', buyerId: 'B1', buyerVersion: 1, brandId: brand.id,
      name: 'Pinned deal', events: [event] }],
  }
  const ownerHtml = renderToStaticMarkup(createElement(PlaybookStudio, {
    lang: 'en', brand: room.brand, history: [v1], proposal, library: [template],
    impact: playbookImpact(room), migration: migrationPreview(room, 'en'),
    teamRole: 'owner', canWrite: true, actorId: 'owner-1', onSavePlaybook() {},
    onApproveProposal() {}, onRejectProposal() {}, onMigrateDeals() {}, onSaveTemplate() {},
    onDeleteTemplate() {}, onImportTemplates() {}, onCreateBrandFromTemplate() {},
  }))
  assert.match(ownerHtml, /Pending proposal · v2/)
  assert.match(ownerHtml, /Tighten qualification/)
  assert.match(ownerHtml, /Approve proposal/)
  assert.match(ownerHtml, /Reject proposal/)
  assert.match(ownerHtml, /Reload proposal/)
  assert.match(ownerHtml, /data-reload-proposal/)
  assert.match(ownerHtml, /value="What rollout scope matters in v2\?"/)
  assert.match(ownerHtml, /What rollout scope matters in v2\?/)
  assert.doesNotMatch(ownerHtml, /bos-playbook-publish/)
  assert.match(ownerHtml, /Proposal profile|Name or summary changed/)
  assert.match(ownerHtml, /Migration assistant · target v1/)
  assert.match(ownerHtml, /Migration selected|Migrate selected/)
  assert.match(ownerHtml, /Workspace playbook library/)
  assert.match(ownerHtml, /Starter template/)
  assert.match(ownerHtml, /Create brand from template/)
  assert.match(ownerHtml, /Save as template/)

  const editorHtml = renderToStaticMarkup(createElement(PlaybookStudio, {
    lang: 'en', brand: room.brand, history: [v1], proposal, library: [template],
    teamRole: 'editor', canWrite: true, actorId: 'editor-1', onSavePlaybook() {},
    onSubmitProposal() {}, onWithdrawProposal() {}, onSaveTemplate() {}, onImportTemplates() {},
  }))
  assert.match(editorHtml, /Update proposal/)
  assert.match(editorHtml, /Withdraw proposal/)
  assert.match(editorHtml, /Proposal note/)
  assert.doesNotMatch(editorHtml, /bos-playbook-publish/)
  assert.doesNotMatch(editorHtml, />Approve proposal</)
})
