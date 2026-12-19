'use client'

import {useRef, useState} from 'react'
import {
  ArrowRight, BookOpen, Check, CircleAlert, Download, FileUp, Plus, Sparkles, Upload, X,
} from 'lucide-react'
import type {Brand, Lang, Playbook, PlaybookConfig, PlaybookTemplate} from './model'
import type {Studio} from './use-studio'
import {suggestProfile} from './onboarding'
import {
  brandReadiness, downloadBrandKit, parseBrandKit, seedFromTemplate, type ReadinessKey,
} from './brand-kit'
import {
  defaultPlaybookDraft, playbookBaseLabels, playbookDraftFromTemplate, playbookDraftIssue,
  playbookPreview, playbookTemplateIssue, playbookWarnings,
} from './playbook-draft'
import './brand-studio.css'

const readinessOrder: ReadinessKey[] = ['profile', 'voice', 'playbook', 'sources', 'knowledge', 'buyers']
const readinessText: Record<ReadinessKey, {en: string; zh: string}> = {
  profile: {en: 'Profile', zh: '品牌檔案'},
  voice: {en: 'Voice', zh: '品牌語氣'},
  playbook: {en: 'Playbook', zh: 'Playbook'},
  sources: {en: 'Files', zh: '品牌文件'},
  knowledge: {en: 'Knowledge', zh: '已批准知識'},
  buyers: {en: 'Buyers', zh: '買家名單'},
}
const statusText = {
  ready: {en: 'Ready', zh: '已就緒'},
  needs_setup: {en: 'Needs setup', zh: '待設定'},
  draft: {en: 'Draft', zh: '草稿'},
}
const warningText: Record<string, {en: string; zh: string}> = {
  banned_phrase: {en: 'Banned phrase', zh: '禁用字眼'},
  claim_review: {en: 'Claim review', zh: '聲明待核對'},
  language_mismatch: {en: 'Language mismatch', zh: '語言不符'},
  question_punctuation: {en: 'Question mark', zh: '缺少問號'},
  missing_opportunity_token: {en: 'Missing {opportunity}', zh: '缺少 {opportunity}'},
}

function brandSeed(s: Studio, room: Studio['room']) {
  return room.brand.id === s.brand.id ? s.playbookSeed : undefined
}

function Missing({s, missing}: {s: Studio; missing: ReadinessKey[]}) {
  if (!missing.length) return null
  const {lang} = s
  return <span className="bs-missing">{missing.map(key => readinessText[key][lang]).join(' · ')}</span>
}

export function BrandSwitcher({s}: {s: Studio}) {
  const {t, lang} = s
  const [filter, setFilter] = useState<'all' | 'ready' | 'needs_setup' | 'draft'>('all')
  const [query, setQuery] = useState('')
  const cards = s.archive.rooms.map(room => ({
    room, readiness: brandReadiness(room, undefined, brandSeed(s, room)),
  }))
  const visible = cards.filter(({room, readiness}) => {
    if (filter !== 'all' && readiness.status !== filter) return false
    const term = query.trim().toLowerCase()
    return !term || [room.brand.name, room.brand.project, room.brand.product]
      .some(value => value?.toLowerCase().includes(term))
  })
  const counts = {
    all: cards.length,
    ready: cards.filter(item => item.readiness.status === 'ready').length,
    needs_setup: cards.filter(item => item.readiness.status === 'needs_setup').length,
    draft: cards.filter(item => item.readiness.status === 'draft').length,
  }
  const role = s.workspaceRole
  const roleAction = role === 'viewer' ? t('查看','View')
    : role === 'editor' ? t('繼續草稿','Continue draft') : t('完成設定','Finish setup')
  return <div className="bs-switcher" data-brand-switcher>
    <div className="bs-filter-row">
      <label className="bs-search"><span className="g-sr">{t('搜尋品牌','Search brands')}</span>
        <input aria-label={t('搜尋品牌','Search brands')} value={query} maxLength={80}
          placeholder={t('品牌、產品或市場','Brand, product or market')}
          onChange={event => setQuery(event.target.value)}/>
      </label>
      <div className="bs-filters" role="group" aria-label={t('品牌狀態','Brand status')}>
        {(['all', 'ready', 'needs_setup', 'draft'] as const).map(key =>
          <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {key === 'all' ? t('全部','All') : statusText[key][lang]} {counts[key]}
          </button>)}
      </div>
    </div>
    <div className="bs-brand-list">
      {visible.map(({room, readiness}) => {
        const current = room.brand.id === s.brand.id
        return <article key={room.brand.id} className="bs-brand-card"
          data-readiness={readiness.status} data-brand-id={room.brand.id}>
          <button type="button" className="bs-brand-main" aria-pressed={current}
            onClick={() => s.changeBrand(room.brand.id)}>
            <span><b>{room.brand.name}</b><small>{room.brand.project}</small></span>
            <span className="bs-score">{readiness.score}/{readiness.total}</span>
          </button>
          <div className="bs-brand-meta">
            <span>{room.brand.playbookConfig
              ? `${t('Playbook','Playbook')} v${room.brand.playbookConfig.version}`
              : readiness.playbookDraft ? t('Playbook 草稿','Playbook draft')
                : t('內建流程','Built-in')}</span>
            <span>{room.documents?.length ?? 0} {t('文件','files')}</span>
            <span>{room.opportunities?.length ?? 0} {t('商機','opps')}</span>
          </div>
          <Missing s={s} missing={readiness.missing}/>
          <div className="bs-brand-actions">
            {current ? <span className="bs-current"><Check size={14}/>{t('使用中','Current')}</span> :
              <button type="button" className="g-link" onClick={() => s.changeBrand(room.brand.id)}>
                {t('切換','Switch')}<ArrowRight size={14}/></button>}
            {!s.isTemp && readiness.status !== 'ready' && <button type="button" className="g-link"
              onClick={() => {s.changeBrand(room.brand.id); s.setPanel('profile')}}>
              {roleAction}</button>}
          </div>
        </article>
      })}
      {!visible.length && <p className="g-muted">{t('未有符合篩選嘅品牌。','No brands match this filter.')}</p>}
    </div>
    {!s.isTemp && s.canWrite && <button type="button" className="g-btn" onClick={() => s.setPanel('profile')}>
      <Plus size={15}/>{t('建立品牌','Create a brand')}</button>}
  </div>
}

function blankForm(lang: Lang) {
  return {
    name: '', project: '', product: '', market: '', positioning: '', criteria: '', tone: '',
    exclusions: '', signature: '', defaultLanguage: lang, bannedPhrases: '', approvedClaims: '',
    glossary: '', playbook: 'wholesale' as Playbook,
  }
}

export function BrandPortfolioStudio({s}: {s: Studio}) {
  const {t, lang, brand, room} = s
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [kitMessage, setKitMessage] = useState('')
  const [kitError, setKitError] = useState('')
  const [includeKnowledge, setIncludeKnowledge] = useState(false)
  const [brief, setBrief] = useState('')
  const [choice, setChoice] = useState('built-in:wholesale')
  const [form, setForm] = useState(() => blankForm(lang))
  const fileRef = useRef<HTMLInputElement>(null)
  const templates = s.archive.playbookLibrary ?? []
  const seed = brandSeed(s, room)
  const readiness = brandReadiness(room, undefined, seed)
  const readyCount = s.archive.rooms.filter(item => brandReadiness(item, undefined, brandSeed(s, item)).status === 'ready').length
  const selectedTemplate = choice.startsWith('template:')
    ? templates.find(item => item.id === choice.slice('template:'.length)) : undefined
  const selectedPack = choice.startsWith('template:')
    ? (selectedTemplate?.base ?? 'wholesale')
    : (choice.startsWith('built-in:') ? choice.slice('built-in:'.length) as Playbook : 'wholesale')
  const draftSeed: PlaybookConfig = selectedTemplate
    ? playbookDraftFromTemplate(selectedTemplate, lang)
    : defaultPlaybookDraft(selectedPack, lang)
  const candidateBrand: Brand = {
    id: 'brand-0000-0000-0000-0000-000000000001', name: form.name.trim() || t('新品牌','New brand'),
    project: form.project, product: form.product, market: form.market, positioning: form.positioning,
    criteria: form.criteria, tone: form.tone, exclusions: form.exclusions, glossary: form.glossary,
    signature: form.signature || form.name.trim(), defaultLanguage: form.defaultLanguage,
    bannedPhrases: form.bannedPhrases, approvedClaims: form.approvedClaims, playbook: selectedPack,
    aiModel: 'mimo-v2.6-flash', aiBudgetUsd: 0,
  }
  const warnings = playbookWarnings(draftSeed, candidateBrand)
  const draftIssue = playbookDraftIssue(draftSeed) ?? playbookTemplateIssue(draftSeed)
  const preview = playbookPreview(draftSeed, candidateBrand, lang)
  const draftReadiness = brandReadiness({
    brand: candidateBrand, enabled: true, memories: [], threads: [], manual: [], drafts: [],
    saved: [], documents: [], knowledgeEntries: [],
  }, undefined, draftSeed)
  function setField(key: keyof ReturnType<typeof blankForm>, value: string) {
    setForm(current => ({...current, [key]: value}))
  }
  function suggest() {
    if (!brief.trim()) return
    const suggested = suggestProfile(brief, candidateBrand)
    setForm(current => ({
      ...current,
      name: suggested.name.slice(0, 120), project: suggested.project ?? '',
      product: suggested.product, market: suggested.market, positioning: suggested.positioning,
      criteria: suggested.criteria, tone: suggested.tone, exclusions: suggested.exclusions,
      approvedClaims: suggested.approvedClaims ?? current.approvedClaims,
      glossary: suggested.glossary ?? current.glossary,
      playbook: suggested.playbook ?? current.playbook,
      defaultLanguage: suggested.defaultLanguage ?? current.defaultLanguage,
    }))
    const suggestedPack = suggested.playbook ?? currentPackFallback(choice)
    if (!choice.startsWith('template:')) setChoice('built-in:' + suggestedPack)
  }
  function currentPackFallback(value: string) {
    return value.startsWith('built-in:') ? value.slice('built-in:'.length) : 'wholesale'
  }
  function createDraft() {
    if (!form.name.trim() || !s.canWrite) return
    const profile: Brand = {
      ...candidateBrand, id: 'brand-' + crypto.getRandomValues(new Uint32Array(4)).join('-'),
      name: form.name.trim(),
      project: form.project.trim() || form.name.trim() + (lang === 'zh' ? ' · 市場開拓' : ' · Market development'),
      playbook: selectedPack, signature: form.signature.trim() || form.name.trim(),
      defaultLanguage: form.defaultLanguage,
    }
    s.createBrandDraft(profile, draftSeed)
    setOpen(false)
    setBrief('')
  }
  async function exportKit() {
    if (busy) return
    setBusy(true); setKitError(''); setKitMessage('')
    try {
      const kit = await s.exportBrandKit(brand.id, includeKnowledge)
      downloadBrandKit(kit)
      setKitMessage(t('品牌套件已匯出','Brand kit exported'))
    } catch {
      setKitError(t('未能匯出品牌套件。','Could not export this brand kit.'))
    } finally { setBusy(false) }
  }
  async function importKit(file: File) {
    if (busy) return
    setBusy(true); setKitError(''); setKitMessage('')
    try {
      const parsed = parseBrandKit(JSON.parse(await file.text()))
      await s.importBrandKit(parsed)
      setKitMessage(t('品牌套件已匯入為獨立品牌','Brand kit imported as an independent brand'))
    } catch {
      setKitError(t('品牌套件格式無效，或未有權限匯入。','That brand kit is invalid or you cannot import it.'))
    } finally { setBusy(false) }
  }
  return <section className="bos-brand-studio" aria-label={t('品牌工作台','Brand studio')} data-brand-studio>
    <header className="bs-head">
      <div><h3>{t('品牌組合','Brand portfolio')}</h3>
        <small>{readyCount}/{s.archive.rooms.length} {t('已就緒','ready')}</small></div>
      {s.canWrite && !s.isTemp && <button type="button" className="g-btn" onClick={() => setOpen(value => !value)}
        aria-expanded={open}><Plus size={15}/>{open ? t('收起','Close') : t('新品牌','New brand')}</button>}
    </header>
    <div className="bs-current-card" data-current-readiness={readiness.status}>
      <div><b>{brand.name}</b><span className="bs-status">{statusText[readiness.status][lang]}</span></div>
      <div className="bs-checks">{readinessOrder.map(key =>
        <span key={key} data-done={readiness.checks[key]}>{readiness.checks[key] ? <Check size={13}/> : <CircleAlert size={13}/>}
          {readinessText[key][lang]}</span>)}</div>
      <div className="bs-kit-actions">
        <label className="bs-inline-check"><input type="checkbox" checked={includeKnowledge}
          onChange={event => setIncludeKnowledge(event.target.checked)}/>{t('包括已批准非敏感知識','Include approved non-sensitive knowledge')}</label>
        <button type="button" className="g-btn" disabled={busy} onClick={() => void exportKit()}>
          <Download size={15}/>{t('匯出品牌套件','Export brand kit')}</button>
        <label className="g-btn bs-file"><Upload size={15}/>{t('匯入品牌套件','Import brand kit')}
          <input ref={fileRef} type="file" aria-label={t('匯入品牌套件 JSON','Import brand kit JSON')}
            accept="application/json,.json" disabled={busy||!s.canWrite||s.isTemp}
            onChange={event => {const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''
              if (file) void importKit(file)}}/></label>
      </div>
      {kitMessage && <p role="status" className="bs-success">{kitMessage}</p>}
      {kitError && <p role="alert" className="g-plan-error">{kitError}</p>}
    </div>
    {open && s.canWrite && !s.isTemp && <div className="bs-wizard" data-onboarding-wizard>
      <header><h4>{t('建立品牌草稿','Create a brand draft')}</h4>
        <button type="button" className="g-icon" aria-label={t('關閉','Close')} onClick={() => setOpen(false)}><X size={15}/></button></header>
      <div className="bs-wizard-start">
        <label>{t('起始流程','Starting point')}
          <select aria-label={t('起始流程','Starting point')} value={choice} onChange={event => {
            const next = event.target.value
            setChoice(next)
            if (next.startsWith('built-in:')) {
              const pack = next.slice('built-in:'.length) as Playbook
              setForm(current => ({...current, playbook: pack}))
            } else {
              const template = templates.find(item => item.id === next.slice('template:'.length))
              if (template) setForm(current => ({...current, playbook: template.base}))
            }
          }}>
            <optgroup label={t('內建流程','Built-in packs')}>
              {(Object.keys(playbookBaseLabels) as Playbook[]).map(pack =>
                <option key={pack} value={'built-in:' + pack}>{playbookBaseLabels[pack][lang]}</option>)}
            </optgroup>
            {templates.length > 0 && <optgroup label={t('工作區範本','Workspace templates')}>
              {templates.map(template => <option key={template.id} value={'template:' + template.id}>{template.name}</option>)}
            </optgroup>}
          </select>
        </label>
        <div className="bs-qa" data-template-qa={warnings.length} data-draft-issue={draftIssue ?? ''}>
          {draftIssue ? <span className="bs-qa-bad"><CircleAlert size={14}/>{t('Playbook 草稿有必填項目','Playbook draft needs attention')}</span>
            : warnings.length ? <span className="bs-qa-warn"><CircleAlert size={14}/>{t('範本檢查','Template QA')} · {warnings.length}
              {' '}{t('項提示','checks')}</span>
              : <span className="bs-qa-ok"><Check size={14}/>{t('範本檢查通過','Template QA clear')}</span>}
          {warnings.length > 0 && <small>{[...new Set(warnings)].map(key => warningText[key]?.[lang] ?? key).join(' · ')}</small>}
        </div>
      </div>
      <label>{t('品牌簡介','Brand brief')}
        <textarea rows={3} maxLength={6000} value={brief} aria-label={t('品牌簡介文字','Paste brand brief')}
          placeholder={t('品牌名稱: …\n產品: …\n市場: …','Brand name: …\nProducts: …\nMarkets: …')}
          onChange={event => setBrief(event.target.value)}/></label>
      <button type="button" className="g-btn" disabled={!brief.trim()} onClick={suggest}>
        <Sparkles size={15}/>{t('由簡介建議檔案','Suggest from brief')}</button>
      <div className="bs-fields">
        <label>{t('品牌名稱','Brand name')}<input required maxLength={120} value={form.name}
          onChange={event => setField('name', event.target.value)}/></label>
        <label>{t('專案名稱','Project')}<input maxLength={240} value={form.project}
          onChange={event => setField('project', event.target.value)}/></label>
        <label>{t('產品或服務','Products or services')}<input maxLength={240} value={form.product}
          onChange={event => setField('product', event.target.value)}/></label>
        <label>{t('優先市場','Priority markets')}<input maxLength={240} value={form.market}
          onChange={event => setField('market', event.target.value)}/></label>
        <label className="bs-wide">{t('品牌定位','Positioning')}<textarea rows={2} maxLength={800} value={form.positioning}
          onChange={event => setField('positioning', event.target.value)}/></label>
        <label className="bs-wide">{t('買家條件','Buyer criteria')}<textarea rows={2} maxLength={800} value={form.criteria}
          onChange={event => setField('criteria', event.target.value)}/></label>
        <label>{t('寫信語氣','Writing tone')}<input maxLength={240} value={form.tone}
          onChange={event => setField('tone', event.target.value)}/></label>
        <label>{t('簽名','Signature')}<input maxLength={240} value={form.signature}
          onChange={event => setField('signature', event.target.value)}/></label>
        <label>{t('預設語言','Default language')}
          <select value={form.defaultLanguage} onChange={event => setField('defaultLanguage', event.target.value)}>
            <option value="en">English</option><option value="zh">廣東話</option>
          </select></label>
        <label>{t('已批准聲明','Approved claims')}<textarea rows={2} maxLength={2000} value={form.approvedClaims}
          onChange={event => setField('approvedClaims', event.target.value)}/></label>
        <label>{t('品牌術語','Glossary')}<textarea rows={2} maxLength={4000} value={form.glossary}
          onChange={event => setField('glossary', event.target.value)}/></label>
        <label>{t('禁用字眼','Banned phrases')}<input maxLength={1200} value={form.bannedPhrases}
          onChange={event => setField('bannedPhrases', event.target.value)}/></label>
      </div>
      <div className="bs-draft-checks" data-wizard-readiness={draftReadiness.status}>
        {readinessOrder.map(key => <span key={key} data-done={draftReadiness.checks[key]}>
          {draftReadiness.checks[key] ? <Check size={13}/> : '○'} {readinessText[key][lang]}</span>)}
      </div>
      <details className="bs-preview">
        <summary><BookOpen size={15}/>{t('四輪離線預覽','Four-turn offline preview')} · {t('不呼叫模型','No model call')}</summary>
        <ol>{preview.turns.map(turn => <li key={turn.step}>
          <small>{t('第','Step ')}{turn.step} {t('步','')} · +{turn.afterDays}d · {turn.stageLabel}</small>
          <b>{turn.goal}</b><span>{turn.question}</span>
        </li>)}</ol>
        <small>{t('只作本機模擬，唔會寄出電郵。','Local simulation only. No email will be sent.')}</small>
      </details>
      <button type="button" className="g-primary" disabled={!form.name.trim() || !!draftIssue} onClick={createDraft}>
        {t('建立品牌草稿','Create brand draft')}<ArrowRight size={15}/></button>
      <p className="bs-wizard-foot">{t('品牌同 Playbook 會保持草稿，需由擁有者明確發佈。','Brand and playbook stay as drafts until an owner publishes.')}</p>
    </div>}
  </section>
}
