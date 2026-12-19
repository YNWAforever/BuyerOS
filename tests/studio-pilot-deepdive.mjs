import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from '@playwright/test'

const origin = 'http://127.0.0.1:55224/'
assert.equal(process.env.PILOT_TEST_URL, origin)
const browser = await chromium.launch({headless: true, channel: 'msedge'})
const context = await browser.newContext({viewport: {width: 1440, height: 1000}, locale: 'en-US', serviceWorkers: 'block'})
await context.grantPermissions(['clipboard-read', 'clipboard-write'])
const page = await context.newPage()
page.setDefaultTimeout(30000)
const failures = []
const outbound = []
const notes = {}
const checks = []
page.on('pageerror', error => failures.push(['pageerror', error.message]))
page.on('console', message => {
  if (message.type() === 'error' && !/status of 401/.test(message.text())) failures.push(['console', message.text()])
})
page.on('response', async response => {
  if (response.status() >= 400 && response.status() !== 401) {
    const body = await response.text().catch(() => '')
    failures.push(['http', response.status(), response.request().method(), new URL(response.url()).pathname, body.slice(0, 200)])
  }
})
await context.route('**/*', route => {
  const url = route.request().url()
  if (url.startsWith(origin) || url.startsWith('data:')) return route.continue()
  outbound.push(new URL(url).origin)
  return route.abort()
})

const clean = value => String(value).replace(/\s+/g, ' ').trim()
async function pageText() { return clean(await page.locator('body').innerText()) }
async function shot(name) { await page.screenshot({path: `test-results/${name}.png`}) }
async function waitSaved() { await page.locator('[data-sync="saved"]').waitFor({state: 'attached'}) }
async function change(action) {
  const [response] = await Promise.all([
    page.waitForResponse(result => result.url().endsWith('/api/pilot/workspace') && result.request().method() === 'PUT'),
    action(),
  ])
  assert.ok(response.ok(), `workspace save failed: ${response.status()} ${await response.text()}`)
  await waitSaved()
}
async function closePanel() {
  const panel = page.locator('.g-inline-work')
  if (await panel.count()) {
    await panel.locator('> header').getByRole('button', {name: 'Close', exact: true}).click()
    await panel.waitFor({state: 'detached'})
  }
}
async function send(text, expectAnswer = true) {
  const composer = page.locator('.g-composer textarea')
  await composer.fill(text)
  await composer.press('Enter')
  if (expectAnswer) {
    await page.locator('.g-answer').last().waitFor()
    await page.locator('.g-planning').waitFor({state: 'detached'})
  }
  await waitSaved()
}
async function snapshot() {
  const response = await page.request.get(origin + 'api/pilot/workspace')
  assert.ok(response.ok(), await response.text())
  return response.json()
}

try {
  await page.goto(origin)
  await page.getByRole('button', {name: /Create account|建立帳戶/}).click()
  await page.locator('#pilot-name').fill('deep-' + randomUUID().slice(0, 8))
  await page.locator('#pilot-passphrase').fill(randomUUID())
  await page.locator('form .pilot-primary').click()
  await page.locator('.g-composer textarea').waitFor()
  notes.beforeLanguageSwitch = (await pageText()).slice(0, 600)
  assert.equal((await page.locator('.g-lang').innerText()).trim(), '中')
  assert.equal(await page.locator('.g-brand b').innerText(), 'My brand')
  await change(() => page.locator('.g-lang').click())
  await page.waitForFunction(() => document.querySelector('.g-brand b')?.textContent?.trim() === '我的品牌')
  await change(() => page.locator('.g-lang').click())
  await page.waitForFunction(() => document.querySelector('.g-composer textarea')?.getAttribute('placeholder')?.includes('Who did you meet'))
  await page.waitForFunction(() => document.querySelector('.g-brand b')?.textContent?.trim() === 'My brand')
  notes.afterLanguageSwitch = (await pageText()).slice(0, 800)
  await shot('deep-01-after-register-en')

  // Onboarding: test pasted natural-language brief, then the structured path.
  await page.locator('[data-onboarding-cta="profile"]').click()
  let panel = page.locator('.g-inline-work[data-work="onboarding"]')
  await panel.waitFor()
  await shot('deep-02-onboarding-panel')
  const naturalBrief = 'Northstar Advisory helps B2B revenue teams in the United Kingdom turn forecasts into a weekly operating cadence. We offer a four-week diagnostic, weekly operating reviews and an implementation roadmap. We work best with COOs and finance leaders at growing mid-market companies. Our tone is clear and practical. We avoid guarantees.'
  await panel.getByLabel('Paste brand brief').fill(naturalBrief)
  await panel.getByRole('button', {name: 'Review suggestions'}).click()
  const suggestions = panel.locator('[data-brief-suggestions]')
  await suggestions.waitFor()
  assert.equal(await panel.getByLabel('Brand name').inputValue(), 'My brand')
  assert.equal(await panel.locator('[data-profile-suggestion="name"] input').inputValue(), 'Northstar Advisory')
  assert.equal(await panel.locator('[data-profile-suggestion="playbook"] select').inputValue(), 'services')
  assert.match(await panel.locator('[data-profile-suggestion="name"] [data-suggestion-source]').innerText(),
    /Northstar Advisory helps B2B revenue teams/)
  notes.naturalBriefPending = clean(await suggestions.innerText())
  await shot('deep-03-natural-brief-suggestion')
  await panel.getByRole('button', {name: 'Accept all'}).click()
  notes.naturalBriefSuggestion = {
    name: await panel.getByLabel('Brand name').inputValue(),
    product: await panel.getByLabel('Products or services').inputValue(),
    market: await panel.getByLabel('Priority markets').inputValue(),
    positioning: await panel.getByLabel('Positioning').inputValue(),
    criteria: await panel.getByLabel('Buyer criteria').inputValue(),
    tone: await panel.getByLabel('Writing tone').inputValue(),
    claims: await panel.getByLabel('Approved claims').inputValue(),
    glossary: await panel.getByLabel('Glossary').inputValue(),
    playbook: await panel.getByLabel('Follow-up playbook').inputValue(),
  }
  assert.equal(notes.naturalBriefSuggestion.name, 'Northstar Advisory')
  assert.equal(notes.naturalBriefSuggestion.product, 'Four-week diagnostic | Weekly operating reviews | Implementation roadmap')
  assert.equal(notes.naturalBriefSuggestion.market, 'United Kingdom')
  assert.equal(notes.naturalBriefSuggestion.criteria, 'COOs and finance leaders at growing mid-market companies')
  assert.equal(notes.naturalBriefSuggestion.tone, 'clear and practical')
  assert.equal(notes.naturalBriefSuggestion.playbook, 'services')

  await panel.getByLabel('Paste brand brief').fill([
    'Brand name: Northstar Advisory',
    'Products: Forecast model and operating cadence',
    'Markets: United Kingdom',
    'Positioning: Advisory for growing B2B teams',
    'Buyer criteria: COO and finance leaders in mid-market B2B teams',
    'Tone: Clear and practical',
    'Approved claims: Weekly operating cadence',
    'Glossary: Operating cadence = 營運節奏',
  ].join('\n'))
  await panel.getByRole('button', {name: 'Review suggestions'}).click()
  await panel.locator('[data-brief-suggestions]').waitFor()
  await panel.getByRole('button', {name: 'Accept all'}).click()
  assert.equal(await panel.getByLabel('Brand name').inputValue(), 'Northstar Advisory')
  assert.equal(await panel.getByLabel('Products or services').inputValue(), 'Forecast model and operating cadence')
  await panel.getByLabel('Follow-up playbook').selectOption('services')
  await panel.getByLabel('Default email language').selectOption('en')
  await change(() => panel.getByRole('button', {name: 'Confirm brand profile'}).click())
  await panel.locator('[data-step="profile"][data-done="true"]').waitFor()
  await shot('deep-04-profile-confirmed')

  await panel.locator('input[type="file"]').setInputFiles({
    name: 'northstar-brief.md', mimeType: 'text/markdown',
    buffer: Buffer.from('# Deliverables\n\nStandard advisory engagements include a four-week diagnostic, a forecast model, a weekly operating cadence and a final implementation roadmap.\n\n# Scope\n\nPhase one covers the UK wholesale and retail channel review.\n'),
  })
  await panel.getByText('northstar-brief.md', {exact: true}).waitFor()
  await panel.locator('[data-step="document"][data-done="true"]').waitFor()
  await shot('deep-05-document-added')
  await panel.getByRole('button', {name: 'Ask from my first file'}).click()
  await panel.waitFor({state: 'detached'})
  const composer = page.locator('.g-composer textarea')
  const prefilled = await composer.inputValue()
  assert.match(prefilled, /northstar-brief\.md/)
  await composer.fill('What deliverables are included in the brief?')
  await composer.press('Enter')
  const answer = page.locator('.g-answer').last()
  await answer.locator('[data-evidence-answer]').waitFor()
  await answer.getByRole('button', {name: /northstar-brief\.md.*Deliverables.*c1/}).waitFor()
  assert.match(await answer.innerText(), /four-week diagnostic, a forecast model/i)
  assert.ok(new URL(page.url()).searchParams.get('c'))
  notes.docAnswer = clean(await answer.innerText()).slice(0, 800)
  await shot('deep-06-doc-answer')

  // Finish onboarding: sample reply.
  await page.locator('.g-rail').getByRole('button', {name: 'Brand setup', exact: true}).click()
  panel = page.locator('.g-inline-work[data-work="onboarding"]')
  await panel.waitFor()
  await panel.getByLabel('Sample reply subject').waitFor()
  await panel.getByLabel('Sample reply subject').fill('Northstar Advisory · Forecast model and weekly operating cadence')
  await panel.getByLabel('Sample reply body').fill((await panel.getByLabel('Sample reply body').inputValue()) + '\n\nWe will confirm next steps after the discovery call.')
  await change(() => panel.getByRole('button', {name: 'Confirm and save sample reply'}).click())
  await page.locator('.bo-gdraft').waitFor()
  const afterSample = await snapshot()
  const sampleRoom = afterSample.archive.rooms[0]
  notes.afterSampleReply = {
    manual: sampleRoom.manual.map(item => ({name: item.name, sample: item.sample})),
    drafts: sampleRoom.drafts.map(item => ({subject: item.subject, buyerId: item.buyerId})),
    threads: sampleRoom.threads.map(item => ({title: item.title, stage: item.stage})),
  }
  assert.equal(sampleRoom.manual.find(item => item.sample)?.name, 'Demo buyer')
  assert.equal(sampleRoom.drafts.length, 0)
  await shot('deep-07-sample-reply')

  // Sources: assign document role and create/approve a knowledge answer.
  await closePanel()
  await page.locator('.g-composer .g-tool').first().click()
  panel = page.locator('.g-inline-work[data-work="sources"]')
  await panel.waitFor()
  const roleSelect = panel.locator('select').filter({has: page.locator('option[value="offer"]')}).first()
  if ((await roleSelect.count()) && (await roleSelect.inputValue()) !== 'offer') {
    await change(() => roleSelect.selectOption('offer'))
  }
  const library = panel.locator('.bos-knowledge-library')
  await library.waitFor()
  const chatSources = panel.locator('[data-chat-sources]')
  await chatSources.waitFor()
  const sourceCheck = chatSources.locator('input[type="checkbox"]').first()
  if (!(await sourceCheck.isChecked())) await change(() => sourceCheck.check())
  notes.chatSources = clean(await chatSources.innerText())
  assert.match(notes.chatSources, /Selected for this chat · 1 \/ 1/)
  assert.match(notes.chatSources, /northstar-brief\.md/)
  await shot('deep-08-sources')
  await library.getByRole('button', {name: 'Add knowledge answer', exact: true}).click()
  let form = library.locator('form.bos-knowledge-form')
  await form.waitFor()
  await form.locator('select').first().selectOption('proof')
  await form.getByLabel('Title', {exact: true}).fill('Forecast diagnostic proof')
  await form.getByLabel('Answer body', {exact: true}).fill('A UK distributor reduced forecast variance after a four-week diagnostic and weekly review cadence.')
  await form.getByLabel('Owner', {exact: true}).fill('QA Owner')
  await change(() => form.getByRole('button', {name: 'Submit for review', exact: true}).click())
  let entryRow = library.locator('li').filter({hasText: 'Forecast diagnostic proof'})
  await entryRow.waitFor()
  assert.match(await entryRow.innerText(), /In review/)
  await shot('deep-09-knowledge-pending')
  await change(() => entryRow.getByRole('button', {name: 'Approve', exact: true}).click())
  await library.locator('li').filter({hasText: 'Forecast diagnostic proof'}).getByText('Approved').first().waitFor()
  notes.knowledge = clean(await entryRow.innerText())
  await shot('deep-10-knowledge-approved')
  await closePanel()

  // Buyers: add two real buyers through the UI.
  async function addBuyer(company, observation) {
    await page.locator('.g-rail').getByRole('button', {name: /Buyers/}).click()
    let buyers = page.locator('.g-inline-work[data-work="buyers"]')
    await buyers.waitFor()
    await buyers.getByRole('button', {name: 'Add a buyer', exact: true}).click()
    const form = page.locator('.g-inline-work[data-work="add"] form.g-form')
    await form.waitFor()
    await form.locator('input[name="name"]').fill(company)
    await form.locator('input[name="market"]').fill('United Kingdom')
    await form.locator('select[name="channel"]').selectOption('w')
    await form.locator('textarea[name="signal"]').fill(observation)
    await change(() => form.getByRole('button', {name: 'Add to buyers', exact: true}).click())
    await buyers.waitFor()
  }
  await addBuyer('Contoso Retail', 'UK distributor; revenue operations lead wants weekly forecast review.')
  await addBuyer('Harbour Foods', 'UK wholesaler; evaluating advisory support after a weak forecast cycle.')
  await shot('deep-11-buyers')
  notes.buyers = clean(await page.locator('.g-inline-work[data-work="buyers"]').innerText())
  assert.match(notes.buyers, /2 companies/)
  assert.doesNotMatch(notes.buyers, /Demo buyer|Sample Buyer/)
  await closePanel()

  // Start a new chat and probe the natural-language flow in simulation.
  await page.locator('.g-rail').getByRole('button', {name: 'New chat', exact: true}).click()
  await send('Compare Contoso Retail and Harbour Foods, then draft an English introduction to the better fit.', false)
  await page.waitForTimeout(1200)
  notes.firstAsk = {
    text: (await page.locator('.g-thread').innerText()).slice(0, 2000),
    buttons: await page.locator('.g-thread button').allInnerTexts(),
    selects: await page.locator('.g-thread select').evaluateAll(nodes => nodes.map(node => ({
      label: node.getAttribute('aria-label'), value: node.value,
      options: [...node.options].map(option => option.textContent),
    }))),
    inputs: await page.locator('.g-thread input').evaluateAll(nodes => nodes.map(node => ({
      label: node.getAttribute('aria-label'), value: node.value,
    }))),
  }
  assert.match(notes.firstAsk.text, /United Kingdom · 2 buyers/)
  assert.doesNotMatch(notes.firstAsk.text, /Only 2 records match|Demo buyer|Sample Buyer/)
  assert.match(notes.firstAsk.text, /Start with Harbour Foods\./)
  assert.ok(notes.firstAsk.buttons.some(text => text.includes('Draft email and meeting questions for Harbour Foods')))
  assert.ok(!notes.firstAsk.buttons.some(text => text.includes('Draft email and meeting questions for Contoso Retail')))
  await shot('deep-12-first-ask')

  const shortlistRows = page.locator('.bos-shortlist__rows li')
  await shortlistRows.first().waitFor()
  const harbourRow = shortlistRows.filter({hasText: 'Harbour Foods'})
  await harbourRow.getByRole('button', {name: /Draft email to Harbour Foods/}).click()
  await page.waitForTimeout(1600)
  await page.locator('.g-planning').waitFor({state: 'detached'})
  await waitSaved()
  notes.afterDraftClick = {
    text: (await page.locator('.g-thread').innerText()).slice(0, 2600),
    panels: await page.locator('.g-inline-work').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-work'))),
    inputs: await page.locator('.g-thread input, .g-inline-work input').evaluateAll(nodes => nodes.map(node => ({
      label: node.getAttribute('aria-label'), name: node.getAttribute('name'), value: node.value,
    }))),
    buttons: await page.locator('.g-thread button, .g-inline-work button').allInnerTexts(),
  }
  const draftSection = page.locator('.bo-gdraft').first()
  await draftSection.scrollIntoViewIfNeeded()
  const draftBody = draftSection.locator('textarea')
  const draftSubject = draftSection.locator('input').first()
  const initialBody = await draftBody.inputValue()
  notes.afterDraftClick.body = initialBody
  assert.doesNotMatch(initialBody, /suppliers?|purchasing|product overview|pack sizes?/i)
  notes.afterDraftClick.buttonStates = await draftSection.getByRole('button').evaluateAll(nodes => nodes.map(node => ({
    text: node.textContent.trim(), disabled: node.disabled, aria: node.getAttribute('aria-label'),
  })))
  const copyButton = draftSection.getByRole('button', {name: 'Copy', exact: true})
  notes.afterDraftClick.copyDisabledBeforeEdit = await copyButton.isDisabled()
  assert.equal(notes.afterDraftClick.copyDisabledBeforeEdit, true)
  await draftSection.getByRole('button', {name: 'Confirm draft', exact: true}).waitFor()
  await change(() => draftSection.getByRole('button', {name: 'Confirm draft', exact: true}).click())
  notes.afterDraftClick.copyDisabledAfterConfirm = await copyButton.isDisabled()
  assert.equal(notes.afterDraftClick.copyDisabledAfterConfirm, false)
  assert.equal(await draftBody.inputValue(), initialBody)
  await shot('deep-13-draft-confirmed')

  await change(() => draftBody.fill(initialBody + '\n\nI can also share two discovery times next week.'))
  notes.afterDraftClick.copyDisabledAfterEdit = await copyButton.isDisabled()
  assert.equal(notes.afterDraftClick.copyDisabledAfterEdit, true)
  await change(() => draftSection.getByRole('button', {name: 'Confirm draft', exact: true}).click())
  notes.afterDraftClick.copyDisabledAfterSecondConfirm = await copyButton.isDisabled()
  assert.equal(notes.afterDraftClick.copyDisabledAfterSecondConfirm, false)
  await copyButton.click()
  await draftSection.getByText('Subject and message copied.', {exact: true}).waitFor()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(copied.replace(/\r\n/g, '\n'),
    `${await draftSubject.inputValue()}\n\n${await draftBody.inputValue()}`.replace(/\r\n/g, '\n'))
  assert.match(await draftBody.inputValue(), /I can also share two discovery times next week\./)
  await shot('deep-14-draft-edited-confirmed')
  await change(() => draftSection.getByRole('button', {name: 'Save draft', exact: true}).click())
  notes.afterDraftClick.copyDisabledAfterSave = await copyButton.isDisabled()
  assert.equal(notes.afterDraftClick.copyDisabledAfterSave, false)
  notes.afterDraftClick.savedVersions = clean(await draftSection.locator('.bo-gdraft-history').innerText())

  // Continue after the draft: create a services opportunity, prepare a
  // follow-up, analyze a buyer reply, and inspect Today.
  await closePanel()
  await page.locator('.g-rail').getByRole('button', {name: /Opportunities/}).click()
  await page.locator('.g-planning').waitFor({state: 'detached'})
  let oppAnswer = page.locator('.g-answer').last()
  await oppAnswer.waitFor()
  if (await oppAnswer.getByRole('button', {name: 'Harbour Foods', exact: true}).count()) {
    await oppAnswer.getByRole('button', {name: 'Harbour Foods', exact: true}).click()
    await page.locator('.g-planning').waitFor({state: 'detached'})
    oppAnswer = page.locator('.g-answer').last()
  }
  await oppAnswer.getByRole('button', {name: 'New opportunity', exact: true}).waitFor()
  notes.opportunityEntry = clean(await oppAnswer.innerText())
  await oppAnswer.getByRole('button', {name: 'New opportunity', exact: true}).click()
  let oppForm = oppAnswer.locator('form.gd-form')
  await oppForm.waitFor()
  const topicLabels = await oppForm.locator('fieldset').filter({hasText: 'Topics for this opportunity'})
    .getByRole('button').allInnerTexts()
  notes.opportunityTopics = topicLabels
  assert.ok(topicLabels.some(text => /Scope and deliverables/i.test(text)))
  assert.ok(topicLabels.some(text => /Priority outcomes/i.test(text)))
  assert.ok(topicLabels.some(text => /Budget and fees/i.test(text)))
  assert.ok(!topicLabels.some(text => /Small packs|Samples|Tasting|Packaging|Distribution/i.test(text)))
  const stageSelect = oppForm.getByRole('combobox', {name: 'Sales stage'})
  notes.opportunityStages = await stageSelect.locator('option').allInnerTexts()
  await oppForm.getByLabel('Opportunity name').fill('Advisory diagnostic')
  await stageSelect.selectOption('discovery')
  await oppForm.getByLabel('Interaction note').fill('Buyer wants a four-week diagnostic for UK wholesale teams.')
  await oppForm.getByLabel('Requirements').fill('Forecast model and weekly operating reviews')
  await oppForm.getByLabel('Open questions').fill('Who will sponsor the weekly review?')
  await oppForm.getByLabel('Follow up when').fill('Next week')
  await shot('deep-15-opportunity-form')
  await change(() => oppForm.getByRole('button', {name: 'Confirm opportunity', exact: true}).click())
  await oppAnswer.getByRole('button', {name: 'Prepare follow-up', exact: true}).waitFor()
  notes.opportunityCreated = clean(await oppAnswer.innerText())
  assert.match(notes.opportunityCreated, /Discovery in progress/)
  assert.doesNotMatch(notes.opportunityCreated, /Active evaluation/)

  await oppAnswer.getByRole('button', {name: 'Prepare follow-up', exact: true}).click()
  const oppSubject = oppAnswer.getByLabel('Opportunity subject')
  const oppEmail = oppAnswer.getByLabel('Opportunity email')
  await oppEmail.waitFor()
  notes.opportunityFollowup = {
    subject: await oppSubject.inputValue(),
    body: await oppEmail.inputValue(),
  }
  await oppEmail.fill((await oppEmail.inputValue()) + '\n\nI can share two proposed session dates.')
  await shot('deep-16-opportunity-followup')
  await change(() => oppAnswer.getByRole('button', {name: 'Save private draft', exact: true}).click())
  await oppAnswer.getByRole('button', {name: 'Analyze buyer reply', exact: true}).waitFor()

  await oppAnswer.getByRole('button', {name: 'Analyze buyer reply', exact: true}).click()
  let workPanel = page.locator('.g-inline-work[data-work="buyerReply"]')
  await workPanel.waitFor()
  await workPanel.getByLabel('Incoming message').fill(
    'Thanks for the follow-up. We are interested in a four-week diagnostic. We need a proposal and want the first phase to cover forecasting and weekly operating reviews. Could you share the scope and timeline? Budget is still being confirmed.')
  await workPanel.getByRole('button', {name: 'Analyze privately', exact: true}).click()
  await page.locator('.g-planning').waitFor({state: 'detached'})
  await waitSaved()
  const replyAnswer = page.locator('.g-answer').last()
  const replyReview = replyAnswer.locator('.gb-review')
  await replyReview.waitFor()
  notes.replyReview = {
    text: clean(await replyReview.innerText()),
    labels: await replyReview.locator('label').allInnerTexts(),
    selects: await replyReview.locator('select').evaluateAll(nodes => nodes.map(node => ({
      value: node.value,
      options: [...node.options].map(option => option.textContent),
    }))),
    buttons: await replyReview.getByRole('button').allInnerTexts(),
  }
  const beforeReplyDraft = await snapshot()
  const beforeDealEvents = beforeReplyDraft.archive.rooms.find(room => room.brand.name === 'Northstar Advisory')
    .opportunities.find(deal => deal.name === 'Advisory diagnostic').events.length
  const opportunitySelect = replyReview.locator('.gb-lane select').first()
  await opportunitySelect.waitFor()
  assert.match(await opportunitySelect.evaluate(node => node.options[node.selectedIndex]?.textContent ?? ''),
    /Advisory diagnostic/)
  await replyReview.getByRole('button', {name: 'Confirm opportunity update', exact: true}).waitFor()
  await shot('deep-17-reply-review')
  await change(() => replyReview.getByRole('button', {name: 'Confirm opportunity update', exact: true}).click())
  await replyReview.getByText('Opportunity update saved', {exact: true}).waitFor()
  const afterUpdate = await snapshot()
  const updatedDeal = afterUpdate.archive.rooms.find(room => room.brand.name === 'Northstar Advisory')
    .opportunities.find(deal => deal.name === 'Advisory diagnostic')
  const updateEvent = updatedDeal.events.at(-1)
  assert.equal(updatedDeal.events.length, beforeDealEvents + 1)
  assert.equal(updateEvent.kind, 'update')
  assert.equal(updateEvent.stage, 'proposal')
  assert.match(updateEvent.note, /Proposal requested/i)
  assert.match(updateEvent.requirements, /forecasting and weekly operating reviews/i)
  assert.ok(updateEvent.topics.includes('scope') && updateEvent.topics.includes('budget'))
  assert.ok(updateEvent.gaps.includes('scope') && updateEvent.gaps.includes('budget'))
  notes.replyUpdate = {
    stage: updateEvent.stage,
    action: updateEvent.action,
    requirements: updateEvent.requirements,
    gaps: updateEvent.gaps,
    topics: updateEvent.topics,
  }
  await shot('deep-17b-reply-opportunity-updated')
  await replyReview.getByRole('button', {name: 'Prepare private reply', exact: true}).click()
  await page.locator('.g-planning').waitFor({state: 'detached'})
  await waitSaved()
  const replyDraftAnswer = page.locator('.g-answer').last()
  const replyBody = replyDraftAnswer.getByLabel('Reply body')
  await replyBody.waitFor()
  notes.replyDraft = {
    subject: await replyDraftAnswer.getByLabel('Reply subject').inputValue(),
    body: await replyBody.inputValue(),
    labels: await replyDraftAnswer.locator('.gb-review label').allInnerTexts(),
  }
  await shot('deep-18-reply-draft')
  const replyDraftSection = replyDraftAnswer.locator('.gb-outgoing')
  const saveReply = replyDraftSection.locator('button').filter({hasText: 'Save reply draft'})
  await saveReply.waitFor()
  const canSaveReply = await saveReply.isEnabled()
  if (canSaveReply) {
    await change(() => saveReply.click())
  }
  const afterReplyDraft = await snapshot()
  const endedDeal = afterReplyDraft.archive.rooms.find(room => room.brand.name === 'Northstar Advisory')
    .opportunities.find(deal => deal.name === 'Advisory diagnostic')
  notes.replyWrites = {
    beforeEvents: beforeDealEvents,
    afterEvents: endedDeal.events.length,
    kinds: endedDeal.events.map(event => event.kind),
    savedDraft: await replyDraftSection.locator('button').allInnerTexts(),
  }
  assert.equal(notes.replyWrites.afterEvents, beforeDealEvents + 2)
  assert.deepEqual(notes.replyWrites.kinds.slice(-2), ['update', 'draft'])
  assert.doesNotMatch(notes.replyDraft.subject + '\n' + notes.replyDraft.body, /\bpack(?:s|aging)?\b|\brice\b/i)

  // Today: inspect conversion language, schedule the follow-up and log one
  // outreach from the standard cockpit.
  await closePanel()
  await page.locator('.g-rail').getByRole('button', {name: 'Today', exact: true}).click()
  const todayPanel = page.locator('.g-inline-work[data-work="today"]')
  await todayPanel.waitFor()
  notes.todayInitial = clean(await todayPanel.innerText())
  assert.match(notes.todayInitial, /Meetings/)
  assert.match(notes.todayInitial, /Proposals/)
  assert.doesNotMatch(notes.todayInitial, /Samples|Quotes/)
  await shot('deep-19-today-initial')
  const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Singapore'}).format(new Date())
  const schedule = todayPanel.getByLabel('Schedule Harbour Foods · Advisory diagnostic')
  await schedule.scrollIntoViewIfNeeded()
  await schedule.fill(today)
  await change(() => todayPanel.getByRole('button', {name: 'Confirm date for Harbour Foods · Advisory diagnostic', exact: true}).click())
  const logOutreach = todayPanel.getByRole('button', {name: 'Log outreach Harbour Foods · Advisory diagnostic', exact: true})
  await logOutreach.click()
  const outcomeSelect = todayPanel.getByRole('combobox', {name: 'Outreach outcome Harbour Foods · Advisory diagnostic', exact: true})
  const outcomeOptions = await outcomeSelect.locator('option').allInnerTexts()
  assert.ok(outcomeOptions.includes('Meeting requested'))
  assert.ok(outcomeOptions.includes('Proposal requested'))
  assert.ok(!outcomeOptions.includes('Sample requested'))
  assert.ok(!outcomeOptions.includes('Quotation requested'))
  await outcomeSelect.selectOption('no_response')
  await change(() => todayPanel.getByRole('button', {name: 'Save outreach Harbour Foods · Advisory diagnostic', exact: true}).click())
  notes.todayAfterLog = clean(await todayPanel.innerText())
  await shot('deep-20-today-logged')

  // Playbook Studio: publish a small owner revision, inspect the feedback
  // position and form density, and confirm the active version.
  await closePanel()
  await page.locator('.g-rail').getByRole('button', {name: 'My brand', exact: true}).click()
  const profilePanel = page.locator('.g-inline-work[data-work="profile"]')
  await profilePanel.waitFor()
  const studio = profilePanel.locator('.bos-playbook')
  await studio.waitFor()
  assert.doesNotMatch(await studio.innerText(), /Sample Buyer/)
  notes.playbookBefore = {
    badge: clean(await studio.locator('.bos-playbook-badge').first().innerText()),
    controls: await studio.locator('input, textarea, select, button').count(),
    documentScrollHeight: await page.evaluate(() => document.documentElement.scrollHeight),
    viewportHeight: page.viewportSize()?.height,
  }
  await studio.getByLabel('Summary', {exact: true}).fill('Northstar diagnostic follow-up')
  const scopeDetails = studio.locator('details:has(input[aria-label="Question English Scope and deliverables"])').first()
  await scopeDetails.locator('summary').click()
  const scopeInput = studio.getByLabel('Question English Scope and deliverables', {exact: true})
  const scopeQuestion = 'Which first-phase outcome should we confirm before proposing a diagnostic?'
  await scopeInput.fill(scopeQuestion)
  await scopeInput.scrollIntoViewIfNeeded()
  await shot('deep-21-playbook-edit')
  await change(() => studio.getByRole('button', {name: 'Publish v1', exact: true}).click())
  await page.waitForTimeout(300)
  notes.playbookAfter = {
    badge: clean(await studio.locator('.bos-playbook-badge').first().innerText()),
    noticeTexts: await studio.locator('.bos-playbook-notice').allInnerTexts(),
    scrollY: await page.evaluate(() => window.scrollY),
    publishBox: await studio.locator('.bos-playbook-publish').boundingBox().catch(() => null),
    actions: await studio.locator('.bos-playbook-actions').allInnerTexts(),
  }
  const afterPublish = await snapshot()
  const northstar = afterPublish.archive.rooms.find(room => room.brand.name === 'Northstar Advisory')
  notes.publishedPlaybook = {
    version: northstar.brand.playbookConfig?.version,
    question: northstar.brand.playbookConfig?.gapQuestions?.scope?.en,
    history: northstar.playbookHistory?.length,
  }
  await shot('deep-22-playbook-published')

  console.log(JSON.stringify({notes, checks, failures, outbound}, null, 2))
} catch (error) {
  console.error('DEEP_DIVE_FAILURE', error.message)
  console.error(JSON.stringify({notes, checks, failures, outbound}, null, 2))
  await shot('deep-diagnostic').catch(() => {})
  throw error
} finally {
  await browser.close()
}
