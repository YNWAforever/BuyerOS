'use client'

import { useEffect, useState } from 'react'
import { ArrowRight, BookOpen, Check, FileText, Globe2, Mail, MessageSquare, Search, Sparkles, Upload } from 'lucide-react'
import type { TenantOnboarding } from '../../../studio-pilot/contracts'
import type { Brand, BrandDocument, Brief, Buyer, Lang, Playbook } from './model'
import { DEMO_BUYER_ID } from './model'
import { newDraft } from './draft-model'
import type { Studio } from './use-studio'
import { brandSignature } from './model'
import { isPlaceholderBrandName } from './session'
import { profileFieldLabels, profileSuggestions, type ProfileSuggestion } from './profile-extraction'
import { defaultBuyerQuestion } from './playbook-pack'
export { suggestProfile } from './profile-extraction'
import './onboarding.css'

export function firstDocumentQuestion(doc: BrandDocument, lang: Lang) {
  const heading = doc.chunks[0]?.heading?.trim()
  if (heading) return lang === 'zh'
    ? `根據 ${doc.name}，「${heading}」部分講咩？`
    : `What does ${doc.name} say about the ${heading} section?`
  return lang === 'zh'
    ? `根據 ${doc.name}，呢份文件有咩重點？`
    : `What are the key points in ${doc.name}?`
}

const playbookOptions: Playbook[] = ['wholesale', 'services', 'partnership', 'agency', 'saas']

export function onboardingStatus(s: Studio) {
  const named = !isPlaceholderBrandName(s.brand.name)
  const profileDone = named && (Boolean(s.onboarding?.profileConfirmed) || Boolean(
    s.brand.market && s.brand.product && s.brand.positioning && s.brand.criteria,
  ))
  const docsDone = s.documents.length > 0
  const sourceDone = Boolean(s.hasSourcedAnswer)
  const sampleDone = Boolean(s.onboarding?.sampleReplyDone)
  return {profileDone, docsDone, sourceDone, sampleDone, coreDone: profileDone && docsDone && sourceDone && sampleDone}
}

export function cleanStarterPrompts(s: Studio) {
  const {brand, room, t, lang} = s
  const product = brand.product.split(/[|\r\n]/).map(item => item.trim()).find(Boolean) || brand.name
  const market = brand.market || t('目標市場', 'the target market')
  const doc = room.documents?.[0]
  const starts = [
    doc
      ? {icon: BookOpen, title: t('問品牌文件', 'Ask about your file'), detail: doc.name,
          text: firstDocumentQuestion(doc, lang)}
      : {icon: FileText, title: t('加入品牌文件', 'Add a brand file'), detail: t('用文件回答有依據嘅問題', 'Ground answers in your own file'),
          text: t('我想為 ' + brand.name + ' 加入品牌文件。', 'I want to add a brand document for ' + brand.name + '.')},
    {icon: Mail, title: t('用品牌資料草擬', 'Draft with your brand'), detail: brand.name,
      text: t('用 ' + brand.name + ' 嘅品牌檔案寫一封英文開發信畀潛在買家。',
        'Use ' + brand.name + '’s brand profile to draft an English introduction for a potential buyer.')},
    {icon: Search, title: t('規劃買家研究', 'Plan buyer research'), detail: market,
      text: t('幫我規劃 ' + brand.name + ' 喺 ' + market + ' 嘅買家研究。',
        'Help me plan buyer research for ' + brand.name + ' in ' + market + '.')},
    {icon: MessageSquare, title: t('準備會議問題', 'Prepare meeting questions'), detail: product,
      text: t('幫我為 ' + brand.name + ' 準備三個採購會議問題。',
        'Prepare three buyer meeting questions for ' + brand.name + '.')},
  ]
  return starts
}

export function OnboardingCard({s}: {s: Studio}) {
  const {t} = s
  const [busy, setBusy] = useState(false)
  if (!s.tenantClean || s.demoActive || !s.canWrite || s.isTemp) return null
  const status = onboardingStatus(s)
  if (status.coreDone) return null
  const next = !status.profileDone ? 'profile' : !status.docsDone ? 'document'
    : !status.sourceDone ? 'source' : 'sample'
  const labels = {
    profile: t('設定品牌檔案', 'Set up your brand profile'),
    document: t('加入第一份品牌文件', 'Add your first brand document'),
    source: t('用文件問第一個問題', 'Ask your first question from your file'),
    sample: t('睇一份示例回覆', 'Review a sample reply'),
  }
  const details = {
    profile: t('填寫品牌名、產品、市場同買家條件，之後所有建議都會用你嘅品牌資料。',
      'Add your brand name, products, market and buyer criteria so every suggestion uses your details.'),
    document: t('上載品牌簡介或加入網頁，回答會引用你嘅內容。',
      'Upload a brand brief or add a page so answers cite your own content.'),
    source: t('揀一份已加入嘅文件，直接喺對話入面提問。',
      'Select one of your uploaded files and ask a question in this chat.'),
    sample: t('用你嘅品牌語氣草擬一封示例回覆，修改後確認儲存。',
      'Draft a sample reply in your brand voice, edit it and confirm it.'),
  }
  const steps = [
    [status.profileDone, t('品牌檔案', 'Brand profile')],
    [status.docsDone, t('品牌文件', 'Brand document')],
    [status.sourceDone, t('引用回答', 'Sourced answer')],
    [status.sampleDone, t('示例回覆', 'Sample reply')],
  ]
  async function exploreDemo() {
    if (busy) return
    setBusy(true)
    try { await s.openDemo() } finally { setBusy(false) }
  }
  function act() {
    if (next === 'source') {
      const doc = s.documents[0]
      if (doc) s.prepareDocumentQuestion(doc.id, firstDocumentQuestion(doc, s.lang))
      return
    }
    s.setPanel('onboarding')
  }
  return <section className="bos-onboard-card" data-onboarding="card" aria-label={t('品牌起步', 'Getting started')}>
    <div className="bos-onboard-card-head">
      <div><span className="bos-onboard-kicker"><Sparkles size={14}/>{t('第一步', 'First step')}</span>
        <h2>{t('設定你嘅品牌', 'Set up your brand')}</h2></div>
      <span className="bos-onboard-count">{steps.filter(([done]) => done).length} / {steps.length}</span>
    </div>
    <ol className="bos-onboard-steps" aria-label={t('起步進度', 'Getting started progress')}>
      {steps.map(([done, label]) => <li key={String(label)} data-done={!!done}>{done ? <Check size={14}/> : <span aria-hidden>○</span>}{label}</li>)}
    </ol>
    <div className="bos-onboard-next">
      <div><b>{labels[next]}</b><p>{details[next]}</p></div>
      <button type="button" className="g-primary" data-onboarding-cta={next} onClick={act}>
        {next === 'source' ? t('揀文件提問', 'Ask from my file') : t('繼續設定', 'Continue setup')}<ArrowRight size={16}/>
      </button>
    </div>
    <div className="bos-onboard-card-foot">
      <button type="button" className="g-link" disabled={busy} onClick={() => void exploreDemo()}>
        {t('探索示範沙盒', 'Explore demo sandbox')}
      </button>
      <button type="button" className="g-link" onClick={() => s.setPanel('onboarding')}>{t('開啟品牌起步指南', 'Open setup guide')}</button>
    </div>
  </section>
}

export function DemoBanner({s}: {s: Studio}) {
  if (!s.demoActive) return null
  return <div className="bos-demo-banner" role="status" data-demo="active">
    <span><Sparkles size={15}/>{s.t('示範沙盒 · 只顯示範例品牌同買家資料，唔會混入你嘅真實品牌。',
      'Demo sandbox · Sample brands and buyers only. Nothing here is mixed into your real brand.')}</span>
    <button type="button" onClick={s.exitDemo}>{s.t('返回我嘅品牌', 'Back to my brand')}<ArrowRight size={15}/></button>
  </div>
}

export function BrandOnboarding({s}: {s: Studio}) {
  const {t, brand, lang} = s
  const claimsLocked=!!s.workspaceId&&s.workspaceRole!=='owner'
  const [summary, setSummary] = useState<TenantOnboarding>()
  const [briefText, setBriefText] = useState('')
  const [suggestions, setSuggestions] = useState<ProfileSuggestion[]>([])
  const [briefReviewed, setBriefReviewed] = useState(false)
  const [suggestionNotice, setSuggestionNotice] = useState('')
  const [form, setForm] = useState({
    name: brand.name, project: brand.project, product: brand.product, market: brand.market,
    positioning: brand.positioning, criteria: brand.criteria, tone: brand.tone,
    exclusions: brand.exclusions, approvedClaims: brand.approvedClaims ?? '', glossary: brand.glossary ?? '',
    playbook: brand.playbook ?? 'wholesale', defaultLanguage: brand.defaultLanguage ?? lang,
  })
  const [fileUrl, setFileUrl] = useState('')
  const sampleBuyer: Buyer = {
    id: DEMO_BUYER_ID, name: t('示例買家', 'Demo buyer'), channel: 'w', sample: true,
    region: {en: brand.market || t('目標市場', 'Target market'), zh: brand.market || t('目標市場', 'Target market')},
    signal: {en: 'Sample buyer for onboarding practice only.', zh: '只作起步示範嘅模擬買家。'},
    question: defaultBuyerQuestion(brand),
    date: new Date().toISOString().slice(0, 10), eligibility: 'accepted', version: 1,
  }
  const sampleBrief: Brief = {...s.thread.brief, product: brand.product || brand.name, market: brand.market,
    language: brand.defaultLanguage ?? lang, email: true, count: 1, revision: s.thread.brief.revision || 1}
  const preview = newDraft({...brand, signature: brand.signature || brandSignature(brand)}, sampleBuyer, sampleBrief, 'intro')
  const [sampleSubject, setSampleSubject] = useState(preview.subject)
  const [sampleBody, setSampleBody] = useState(preview.body)
  useEffect(() => {
    setForm({
      name: brand.name, project: brand.project, product: brand.product, market: brand.market,
      positioning: brand.positioning, criteria: brand.criteria, tone: brand.tone,
      exclusions: brand.exclusions, approvedClaims: brand.approvedClaims ?? '', glossary: brand.glossary ?? '',
      playbook: brand.playbook ?? 'wholesale', defaultLanguage: brand.defaultLanguage ?? lang,
    })
  }, [brand.id])
  useEffect(() => {
    setSampleSubject(preview.subject)
    setSampleBody(preview.body)
  }, [preview.subject, preview.body])
  useEffect(() => {
    if (!s.pilot || !s.tenantClean || s.demoActive) return
    let active = true
    void s.pilot.onboarding().then(next => {if (active) setSummary(next)}).catch(() => {})
    return () => {active = false}
  }, [s.pilot, s.tenantClean, s.demoActive, s.brand.id, s.documents.length, s.onboarding?.profileConfirmed,
    s.onboarding?.sampleReplyDone, s.hasSourcedAnswer, s.room.threads.length, s.members?.length, s.pilot?.status])
  const status = onboardingStatus(s)
  const set = (key: keyof typeof form, value: string) => setForm(current => ({...current, [key]: value}))
  function reviewBrief() {
    const next = profileSuggestions(briefText).filter(item => !(claimsLocked && item.field === 'approvedClaims'))
    setSuggestions(next)
    setBriefReviewed(true)
    setSuggestionNotice('')
  }
  function fillLabelledExample() {
    setBriefText([
      'Brand name: ', 'Products: ', 'Markets: ', 'Positioning: ', 'Buyer criteria: ',
      'Tone: ', 'Approved claims: ', 'Glossary: ',
    ].join('\n'))
    setSuggestions([])
    setBriefReviewed(false)
    setSuggestionNotice('')
  }
  function updateSuggestion(field: ProfileSuggestion['field'], value: string) {
    setSuggestions(items => items.map(item => item.field === field ? {...item, value} : item))
  }
  function acceptSuggestion(item: ProfileSuggestion) {
    if (!item.value.trim()) return
    set(item.field as keyof typeof form, item.value.trim())
    setSuggestions(items => items.filter(value => value.field !== item.field))
    setSuggestionNotice(t(`已採用「${profileFieldLabels[item.field][lang]}」；確認前仍可修改。`,
      `Applied “${profileFieldLabels[item.field].en}”. You can edit it before confirming.`))
  }
  function skipSuggestion(field: ProfileSuggestion['field']) {
    setSuggestions(items => items.filter(item => item.field !== field))
    setSuggestionNotice(t('已略過此欄位。','Skipped this field.'))
  }
  function acceptAllSuggestions() {
    for (const item of suggestions) {
      if (item.value.trim()) set(item.field as keyof typeof form, item.value.trim())
    }
    const count = suggestions.length
    setSuggestions([])
    setSuggestionNotice(t(`已採用 ${count} 項建議；確認前仍可修改。`,`Applied ${count} suggestions. You can edit them before confirming.`))
  }
  function skipAllSuggestions() {
    setSuggestions([])
    setSuggestionNotice(t('已略過所有建議。','All suggestions dismissed.'))
  }
  function confirmProfile() {
    const name = form.name.trim()
    if (isPlaceholderBrandName(name)) return
    const next: Brand = {...brand, ...form, name,
      approvedClaims:claimsLocked?brand.approvedClaims:form.approvedClaims,
      project: form.project.trim() || name + (lang === 'zh' ? ' · 市場開拓' : ' · Market development'),
      playbook: form.playbook, defaultLanguage: form.defaultLanguage}
    s.saveOnboardingProfile(next, {mode: 'clean', profileConfirmed: true})
  }
  if (!s.tenantClean) return <div className="bos-onboard-panel">
    <h3>{t('品牌起步', 'Getting started')}</h3>
    <p>{t('品牌起步指南適用於全新 SaaS 工作區。呢個工作區已載入原有品牌資料。',
      'This setup guide is for new clean SaaS workspaces. This workspace already has existing brand data.')}</p>
    <button type="button" className="g-btn" onClick={() => s.setPanel('profile')}>{t('開啟品牌設定', 'Open brand settings')}</button>
  </div>
  if (s.demoActive) return <div className="bos-onboard-panel">
    <h3>{t('示範沙盒已開啟', 'Demo sandbox is open')}</h3>
    <p>{t('呢度嘅品牌同買家只係示範資料。返回你嘅品牌可以繼續設定。',
      'The brands and buyers here are sample data. Return to your brand to continue setup.')}</p>
    <button type="button" className="g-primary" onClick={s.exitDemo}>{t('返回我嘅品牌', 'Back to my brand')}</button>
  </div>
  return <div className="bos-onboard-panel" data-onboarding="panel">
    <h3>{t('品牌起步指南', 'Brand setup guide')}</h3>
    <p className="g-muted">{t('逐步設定你嘅品牌。每一步都可以修改，資料只會用喺呢個工作區。',
      'Set up your brand step by step. You can edit every step; the data stays in this workspace.')}</p>
    <section className="bos-onboard-section" data-step="profile" data-done={status.profileDone}>
      <h4><span className="bos-onboard-step-no">1</span>{t('品牌檔案', 'Bring your brand')} {status.profileDone && <Check size={15}/>}</h4>
      <p>{t('貼上品牌簡介或標籤格式文字，系統會先建議欄位，經你逐項接受先寫入。你亦可以直接填寫。',
        'Paste a brand brief or labelled lines. Suggested fields are shown for review before anything is applied; you can also fill fields directly.')}</p>
      <label>{t('品牌簡介文字', 'Paste brand brief')}
        <textarea aria-label={t('品牌簡介文字', 'Paste brand brief')} rows={3} maxLength={6000} value={briefText}
          onChange={event => {
            setBriefText(event.target.value); setSuggestions([]); setBriefReviewed(false); setSuggestionNotice('')
          }}
          placeholder={t('例如：品牌名稱: …\n產品: …\n市場: …', 'e.g. Brand name: …\nProducts: …\nMarkets: …')}/>
      </label>
      <div className="g-flex">
        <button type="button" className="g-btn" disabled={!briefText.trim()} onClick={reviewBrief}>
          {t('檢視建議欄位', 'Review suggestions')}
        </button>
        <button type="button" className="g-link" onClick={fillLabelledExample}>
          {t('使用標籤格式', 'Use labelled format')}
        </button>
      </div>
      {briefReviewed && <section className="bos-onboard-suggestions" data-brief-suggestions
        data-count={suggestions.length}>
        <header>
          <strong>{t('核對由簡介建議嘅欄位','Review suggested fields')}</strong>
          <small>{t('未採用前唔會寫入品牌檔案。','Nothing is applied until you accept it.')}</small>
        </header>
        {suggestions.length > 0 ? <>
          <ol className="bos-onboard-suggestion-list">
            {suggestions.map(item => <li key={item.field} data-profile-suggestion={item.field}>
              <div className="bos-onboard-suggestion-head">
                <label>{profileFieldLabels[item.field][lang]}</label>
                <button type="button" className="g-link" onClick={() => skipSuggestion(item.field)}>
                  {t('略過','Skip')}
                </button>
              </div>
              {item.field === 'playbook'
                ? <select aria-label={t('建議模式','Suggested playbook')} value={item.value}
                    onChange={event => updateSuggestion(item.field, event.target.value)}>
                    {playbookOptions.map(value => <option key={value} value={value}>
                      {value === 'wholesale' ? t('批發／實體產品','Wholesale products') :
                        value === 'services' ? t('專業服務','Professional services') :
                          value === 'partnership' ? t('夥伴／多渠道','Partnership / multi-touch') :
                            value === 'agency' ? t('代理商／月費服務','Agency / retainer') : t('B2B SaaS 銷售','B2B SaaS sales')}
                    </option>)}
                  </select>
                : ['positioning','criteria','approvedClaims','glossary','exclusions'].includes(item.field)
                  ? <textarea aria-label={t('建議值','Suggested value')}
                      rows={2} value={item.value}
                      onChange={event => updateSuggestion(item.field, event.target.value)}/>
                  : <input aria-label={t('建議值','Suggested value')}
                      value={item.value} maxLength={item.field === 'product' || item.field === 'market' ? 240 : 120}
                      onChange={event => updateSuggestion(item.field, event.target.value)}/>}
              <small data-suggestion-source>{t('原文','From')}: “{item.source}”</small>
              <div className="g-flex">
                <button type="button" className="g-btn" onClick={() => acceptSuggestion(item)}>
                  {t('採用','Accept')}
                </button>
              </div>
            </li>)}
          </ol>
          <div className="g-flex">
            <button type="button" className="g-primary" onClick={acceptAllSuggestions}>
              {t('全部採用','Accept all')}
            </button>
            <button type="button" className="g-link" onClick={skipAllSuggestions}>
              {t('全部略過','Dismiss all')}
            </button>
          </div>
        </> : <p role="status">
          {suggestionNotice || t('未能可靠抽取欄位。請直接填寫，或使用標籤格式 Brand name: …',
            'No reliable fields found. Fill the fields manually or use labelled lines such as Brand name: …')}
        </p>}
      </section>}
      {suggestions.length > 0 && suggestionNotice && <p role="status" data-brief-suggestion-status>{suggestionNotice}</p>}
      <div className="bos-onboard-fields">
        <p className="bos-onboard-quick" data-quick-start>
          {t('快速開始：先填品牌名稱、產品或服務、優先市場三項就可以確認；其餘資料可稍後補充。',
            'Quick start: brand name, products or services and priority markets are enough to confirm. Refine the rest later.')}
        </p>
        <label>{t('品牌名稱', 'Brand name')}<input aria-label={t('品牌名稱', 'Brand name')} required value={form.name}
          onChange={event => set('name', event.target.value)} maxLength={120}/></label>
        <label>{t('產品或服務（用 | 分隔）', 'Products or services (separate with |)')}
          <input aria-label={t('產品或服務', 'Products or services')} value={form.product}
            onChange={event => set('product', event.target.value)} maxLength={240}/></label>
        <label>{t('優先市場', 'Priority markets')}<input aria-label={t('優先市場', 'Priority markets')} value={form.market}
          onChange={event => set('market', event.target.value)} maxLength={240}/></label>
        <label>{t('品牌定位', 'Positioning')}<textarea aria-label={t('品牌定位', 'Positioning')} rows={2} value={form.positioning}
          onChange={event => set('positioning', event.target.value)} maxLength={800}/></label>
        <label>{t('買家條件', 'Buyer criteria')}<textarea aria-label={t('買家條件', 'Buyer criteria')} rows={2} value={form.criteria}
          onChange={event => set('criteria', event.target.value)} maxLength={800}/></label>
        <label>{t('寫信語氣', 'Writing tone')}<input aria-label={t('寫信語氣', 'Writing tone')} value={form.tone}
          onChange={event => set('tone', event.target.value)} maxLength={240}/></label>
        <label>{t('已批准聲明', 'Approved claims')}<textarea disabled={claimsLocked} aria-label={t('已批准聲明', 'Approved claims')} rows={2} value={form.approvedClaims}
          onChange={event => set('approvedClaims', event.target.value)} maxLength={2000}/></label>
        <label>{t('品牌術語', 'Glossary')}<textarea aria-label={t('品牌術語', 'Glossary')} rows={2} value={form.glossary}
          onChange={event => set('glossary', event.target.value)} maxLength={4000}/></label>
        <label>{t('跟進模式', 'Follow-up playbook')}
          <select aria-label={t('跟進模式', 'Follow-up playbook')} value={form.playbook}
            onChange={event => set('playbook', event.target.value)}>
            <option value="wholesale">{t('批發／實體產品', 'Wholesale products')}</option>
            <option value="services">{t('專業服務', 'Professional services')}</option>
            <option value="partnership">{t('夥伴／多渠道', 'Partnership / multi-touch')}</option>
            <option value="agency">{t('代理商／月費服務', 'Agency / retainer')}</option>
            <option value="saas">{t('B2B SaaS 銷售', 'B2B SaaS sales')}</option>
          </select></label>
        <label>{t('預設電郵語言', 'Default email language')}
          <select aria-label={t('預設電郵語言', 'Default email language')} value={form.defaultLanguage}
            onChange={event => set('defaultLanguage', event.target.value)}>
            <option value="en">English</option><option value="zh">廣東話</option>
          </select></label>
      </div>
      <button type="button" className="g-primary"
        disabled={isPlaceholderBrandName(form.name)} onClick={confirmProfile}>
        {status.profileDone ? t('更新品牌檔案', 'Update brand profile') : t('確認品牌檔案', 'Confirm brand profile')}
      </button>
      {isPlaceholderBrandName(form.name) && <small className="bos-pref-meta" data-profile-name-hint>
        {t('請先輸入你嘅品牌名稱。', 'Enter your brand name to confirm this profile.')}
      </small>}
    </section>

    <section className="bos-onboard-section" data-step="document" data-done={status.docsDone}>
      <h4><span className="bos-onboard-step-no">2</span>{t('加入品牌文件', 'Add a brand document')} {status.docsDone && <Check size={15}/>}</h4>
      <p>{t('上載 PDF、DOCX、Markdown、文字檔，或加入公開 HTTPS 網頁。文件會只用於呢個品牌。',
        'Upload a PDF, DOCX, Markdown or text file, or add a public HTTPS page. Files are used only for this brand.')}</p>
      <div className="bos-onboard-upload">
        <label className="g-btn bos-onboard-file"><Upload size={15}/>{s.documentBusy ? t('讀取中…', 'Reading…') : t('上載品牌文件', 'Upload brand file')}
          <input type="file" aria-label={t('上載品牌文件', 'Upload brand file')} disabled={s.documentBusy}
            accept=".pdf,.docx,.md,.markdown,.txt,.csv"
            onChange={event => {const input = event.currentTarget; const file = input.files?.[0]; input.value = ''
              if (file) void s.uploadDocument(file).catch(() => {})}}/></label>
        <form className="g-flex" onSubmit={event => {event.preventDefault()
          if (!fileUrl.trim()) return
          const url = fileUrl.trim(); setFileUrl('')
          void s.uploadDocumentUrl(url).catch(() => {})}}>
          <input aria-label={t('品牌網頁網址', 'Brand page URL')} type="url" value={fileUrl} maxLength={500}
            placeholder="https://…" onChange={event => setFileUrl(event.target.value)}/>
          <button className="g-btn" disabled={s.documentBusy || !fileUrl.trim()}>
            <Globe2 size={15}/>{t('加入網頁', 'Add page')}
          </button>
        </form>
      </div>
      {s.documentError && <p role="alert" className="g-plan-error">{s.documentError}</p>}
      {s.documents.length > 0 && <ul className="bos-onboard-docs">{s.documents.map(doc =>
        <li key={doc.id}><FileText size={15}/><span>{doc.name}</span>
          <button type="button" className="g-link" onClick={() => s.prepareDocumentQuestion(doc.id, firstDocumentQuestion(doc, lang))}>
            {t('用呢份文件提問', 'Ask from this file')}
          </button>
        </li>)}</ul>}
    </section>

    <section className="bos-onboard-section" data-step="source" data-done={status.sourceDone}>
      <h4><span className="bos-onboard-step-no">3</span>{t('用文件問第一個問題', 'Ask your first sourced question')} {status.sourceDone && <Check size={15}/>}</h4>
      <p>{status.sourceDone ? t('已收到引用品牌文件嘅回答。', 'You have a cited answer from your brand document.')
        : s.documents.length ? t('已選中文件，喺對話入面送出問題就會顯示引用段落。',
          'Your file is selected. Send the question in the chat to see its cited passage.')
          : t('先加入一份品牌文件。', 'Add a brand document first.')}</p>
      {s.documents.length > 0 && !status.sourceDone && <button type="button" className="g-btn"
        onClick={() => s.prepareDocumentQuestion(s.documents[0].id, firstDocumentQuestion(s.documents[0], lang))}>
        <BookOpen size={15}/>{t('用第一份文件提問', 'Ask from my first file')}
      </button>}
    </section>

    <section className="bos-onboard-section" data-step="sample" data-done={status.sampleDone}>
      <h4><span className="bos-onboard-step-no">4</span>{t('修改並確認示例回覆', 'Edit and confirm a sample reply')} {status.sampleDone && <Check size={15}/>}</h4>
      <p>{t('呢封示例回覆由你嘅品牌檔案產生，你可以修改主旨或內文後儲存。',
        'This sample reply is generated from your brand profile. Edit the subject or body, then save it.')}</p>
      <div className="bos-onboard-sample">
        <label>{t('主旨', 'Subject')}<input aria-label={t('示例回覆主旨', 'Sample reply subject')} value={sampleSubject}
          onChange={event => setSampleSubject(event.target.value)} maxLength={500}/></label>
        <label>{t('內文', 'Body')}<textarea aria-label={t('示例回覆內文', 'Sample reply body')} rows={7} value={sampleBody}
          onChange={event => setSampleBody(event.target.value)} maxLength={8000}/></label>
        <button type="button" className="g-primary" disabled={!status.profileDone || !sampleSubject.trim() || !sampleBody.trim()}
          onClick={() => s.confirmSampleReply(sampleSubject, sampleBody)}>
          {status.sampleDone ? t('儲存更新示例回覆', 'Save updated sample reply') : t('確認並儲存示例回覆', 'Confirm and save sample reply')}
        </button>
      </div>
    </section>

    <section className="bos-onboard-section" data-step="team" data-done={Boolean(summary?.events?.teammate_invited)}>
      <h4><span className="bos-onboard-step-no">5</span>{t('邀請同事', 'Invite a teammate')}</h4>
      <p>{s.workspaceId ? t('團隊工作區可以分派審閱同留言；邀請只會寄畀你指定嘅帳戶或已驗證電郵。',
        'Team workspaces enable review and comments; invitations go only to the account or verified email you choose.')
        : t('建立團隊工作區就可以邀請同事。你亦可以先繼續自己嘅品牌起步。',
          'Create a team workspace to invite teammates. You can also continue your own brand setup first.')}</p>
      <button type="button" className="g-btn" onClick={() => s.setPanel('team')}>
        <Mail size={15}/>{s.workspaceId ? t('開啟邀請設定', 'Open invite settings') : t('建立團隊工作區', 'Create a team workspace')}
      </button>
    </section>

    {summary && <p className="bos-onboard-progress" data-activation-progress={summary.completed.length}>
      {t('起步進度只會以事件同時間記錄，唔會儲存你嘅對話內容。',
        'Progress records milestones and timestamps only, never your conversation text.')}
    </p>}
    <div className="bos-onboard-panel-foot">
      <button type="button" className="g-link" onClick={() => { void s.openDemo() }}>
        {t('探索示範沙盒', 'Explore demo sandbox')}
      </button>
    </div>
  </div>
}
