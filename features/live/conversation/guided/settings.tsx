import { useEffect, useRef, useState } from 'react'
import { Bookmark, Check, Download, FileUp, History, LockKeyhole, Pencil, Plus, RotateCcw, Send, ShieldCheck, Trash2 } from 'lucide-react'
import { preferenceChannel } from './brand'
import { brandPlaybook, channels, type Brand, type Lang, type Memory, type Playbook, type PlaybookConfig,
  type PlaybookCopy, type PlaybookGap, type PlaybookProposal, type PlaybookStage, type PlaybookTemplate } from './model'
import { canonicalPreference, classifyPreference, preferenceOptions, preferenceText } from './preferences'
import type { AiModel } from '../../../studio-pilot/contracts'
import { defaultGapsFor, gaps, gapsFor, stages, stagesFor } from './opportunities'
import { outcomeReasonLabels, type OutcomeReason } from './followup'
import type { LearningRecommendation, OutcomeLearning } from './outcome-learning'
import {
  defaultPlaybookDraft, downloadPlaybookTemplate, nextPlaybookVersion, parsePlaybookTemplateImport, playbookDiff,
  playbookDraftFromBrand, playbookDraftFromConfig, playbookDraftFromTemplate, playbookDraftIssue, playbookPreview,
  playbookBaseLabels, playbookWarnings, publishablePlaybookDraft,
  type MigrationItem, type PlaybookImpactSummary,
} from './playbook-draft'
import './settings.css'

type SettingsProps = {
  lang: Lang
  brand: Brand
  memories: Memory[]
  personal?: Memory[]
  documents?: { name: string }[]
  models?: AiModel[]
  spendingDisabled?: boolean
  teamRole?: 'owner' | 'editor' | 'viewer'
  playbookHistory?: PlaybookConfig[]
  playbookProposal?: PlaybookProposal
  playbookLibrary?: PlaybookTemplate[]
  playbookSeed?: PlaybookConfig
  playbookImpact?: PlaybookImpactSummary
  learning?: OutcomeLearning
  migration?: { targetVersion?: number; items: MigrationItem[] }
  canWrite?: boolean
  actorId?: string
  onSavePlaybook?: (brand: Brand, history: PlaybookConfig[]) => void
  onSubmitProposal?: (config: PlaybookConfig, note?: string) => void
  onApproveProposal?: (config?: PlaybookConfig) => void
  onRejectProposal?: () => void
  onWithdrawProposal?: () => void
  onMigrateDeals?: (ids: string[]) => void
  onSaveTemplate?: (draft: PlaybookConfig, name: string, summary: string) => void
  onDeleteTemplate?: (id: string) => void
  onImportTemplates?: (items: Omit<PlaybookTemplate, 'id' | 'createdBy' | 'createdAt'>[]) => void
  onCreateBrandFromTemplate?: (template: PlaybookTemplate) => void
  onPersonal?: (items: Memory[]) => void
  pilot?: boolean
  enabled: boolean
  onSave: (brand: Brand) => void
  onMemories: (items: Memory[]) => void
  onEnabled: (on: boolean) => void
  onCreate: (brand: Brand) => void
  onOpenDocuments?: () => void
  onOpenBuyers?: () => void
  onOpenReply?: () => void
}

type PromptProps = {
  lang: Lang
  brand: Brand
  proposal: Memory
  pilot?: boolean
  onAccept: (memory: Memory) => void
  onDismiss: () => void
}

const fields = [
  ['name', '品牌名稱', 'Brand name'],
  ['project', '市場項目', 'Market project'],
  ['product', '產品（多項用 | 分隔）', 'Products (separate with |)'],
  ['market', '優先市場', 'Priority markets'],
  ['positioning', '品牌定位', 'Positioning'],
  ['criteria', '揀買家嘅條件', 'Buyer criteria'],
  ['tone', '寫信語氣', 'Writing tone'],
  ['exclusions', '想避開嘅對象或字眼', 'Buyers or wording to avoid'],
] as const

const emptyBrand: Brand = {
  id: '', name: '', project: '', product: '', market: '',
  positioning: '', criteria: '', tone: '', exclusions: '', glossary: '',
  playbook: 'wholesale', signature: '', defaultLanguage: 'en', bannedPhrases: '', approvedClaims: '',
  aiModel: 'mimo-v2.6-flash', aiBudgetUsd: 0,
}

function Profile({ lang, brand, onSave, onCreate, pilot, models, spendingDisabled, teamRole }: SettingsProps) {
  const zh = lang === 'zh'
  const [changes, setChanges] = useState<Partial<Brand>>({})
  const [newBrand, setNewBrand] = useState<Brand | null>(null)
  const draft = newBrand ?? { ...brand, ...changes }
  const rulesLocked = !!teamRole && teamRole !== 'owner'
  function changePolicy(patch: Partial<Brand>){
    if(newBrand)setNewBrand({...newBrand,...patch})
    else setChanges({...changes,...patch})
  }
  const changed = fields.some(([key]) => draft[key] !== brand[key]) ||
    draft.packaging!==brand.packaging || draft.terminology!==brand.terminology ||
    draft.glossary!==brand.glossary || draft.needsFirst!==brand.needsFirst ||
    draft.playbook!==brand.playbook || draft.signature!==brand.signature ||
    draft.defaultLanguage!==brand.defaultLanguage || draft.bannedPhrases!==brand.bannedPhrases ||
    draft.approvedClaims!==brand.approvedClaims || draft.aiModel!==brand.aiModel ||
    draft.aiBudgetUsd!==brand.aiBudgetUsd || draft.approvalPolicy!==brand.approvalPolicy ||
    draft.requireSecondApproval!==brand.requireSecondApproval

  return (
    <form className="bos-pref-profile" onSubmit={event => {
      event.preventDefault()
      const value = { ...draft }
      for (const [key] of fields) value[key] = value[key].trim()
      if (newBrand) {
        if (!value.name) return
        const project = value.project || value.name + (zh ? ' · 市場開拓' : ' · Market development')
        const id = 'brand-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
        onCreate({ ...value, project, id })
        setNewBrand(null)
      } else if (changed) {
        if (pilot) value.project = brand.project
        onSave(value)
        setChanges({})
      }
    }}>
      <div className="bos-pref-row">
        <h3>{newBrand ? (zh ? '新增品牌' : 'New brand') : (zh ? '品牌檔案' : 'Brand profile')}</h3>
        {newBrand ? (
          <button type="button" onClick={() => setNewBrand(null)}>{zh ? '取消' : 'Cancel'}</button>
        ) : (
          <button type="button" onClick={() => setNewBrand(emptyBrand)}>
            <Plus size={16} aria-hidden />{zh ? '新增品牌' : 'New brand'}
          </button>
        )}
      </div>
      <div className="bos-pref-fields" key={newBrand ? 'new' : 'current'}>
        {fields.map(([key, labelZh, labelEn]) => {
          const required = !!newBrand && key === 'name'
          const props = {
            name: key, value: draft[key],
            onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
              const edit = { [key]: event.target.value }
              if (newBrand) setNewBrand({ ...newBrand, ...edit })
              else setChanges({ ...changes, ...edit })
            },
          }
          return (
            <label key={key}>
              <span>{zh ? labelZh : labelEn}{required && (zh ? '（必填）' : ' (required)')}</span>
              {key === 'name' || key === 'project' || key === 'product' || key === 'market'
                ? <input {...props} required={required} autoFocus={required}
                    readOnly={pilot && !newBrand && key === 'project'}
                    placeholder={newBrand && key === 'project' ? (zh ? '留空會用品牌名建立項目' : 'Defaults to the brand name') : undefined} />
                : <textarea {...props} rows={2} />}
            </label>
          )
        })}
      </div>
      {pilot&&<fieldset className="gr-profile">
        <legend>{zh?'跟進買家':'Buyer follow-up'}</legend>
        <p>{zh?'以下資料只供草擬時參考，唔會自動加入電郵。':'Private reference when reviewing a follow-up. These notes stay out of outgoing copy.'}</p>
        {(['packaging','terminology'] as const).map(key=><label key={key}>
          {key==='packaging'?(zh?'包裝及樣辦選項':'Packaging and sample options'):(zh?'常用字眼及譯名':'Preferred terms and translations')}
          <textarea maxLength={240} rows={2} value={draft[key]??''} onChange={e=>{
            const change={[key]:e.target.value}
            if(newBrand)setNewBrand({...newBrand,...change})
            else setChanges({...changes,...change})
          }}/>
        </label>)}
        <label>
          {zh?'電郵預覽譯名（每行「中文 = English」）':'Email preview translations (one per line: 中文 = English)'}
          <textarea maxLength={4000} rows={3} placeholder={'營運節奏 = Operating cadence\n預測模型 = Forecast model'} value={draft.glossary??''} onChange={e=>{
            const change={glossary:e.target.value}
            if(newBrand)setNewBrand({...newBrand,...change})
            else setChanges({...changes,...change})
          }}/>
        </label>
        <label className="gr-toggle"><input type="checkbox" checked={!!draft.needsFirst} onChange={e=>{
          if(newBrand)setNewBrand({...newBrand,needsFirst:e.target.checked})
          else setChanges({...changes,needsFirst:e.target.checked})
        }}/>{zh?'會後跟進先了解需要，唔主動講價錢':'Ask about needs before pricing in meeting follow-ups'}</label>
      </fieldset>}
      <fieldset className="gr-profile">
        <legend>{zh?'跟進模式與品牌語氣':'Follow-up playbook and brand voice'}</legend>
        <label>{zh?'跟進模式':'Follow-up playbook'}
          <select value={draft.playbook??'wholesale'} disabled={!!draft.playbookConfig&&!newBrand} onChange={e=>{
            const change={playbook:e.target.value as Brand['playbook']}
            if(newBrand)setNewBrand({...newBrand,...change})
            else setChanges({...changes,...change})
          }}>
            <option value="wholesale">{zh?'批發／實體產品':'Wholesale products'}</option>
            <option value="services">{zh?'專業服務':'Professional services'}</option>
            <option value="partnership">{zh?'夥伴／多渠道':'Partnership / multi-touch'}</option>
            <option value="agency">{zh?'代理商／月費服務':'Agency / retainer'}</option>
            <option value="saas">{zh?'B2B SaaS 銷售':'B2B SaaS sales'}</option>
          </select>
        </label>
        {!!draft.playbookConfig&&!newBrand&&<small>{zh?'已發佈自訂 Playbook；請在下方 Playbook Studio 發佈新版本。':'A custom playbook is published. Publish a new version in Playbook Studio below.'}</small>}
        <label>{zh?'預設電郵語言':'Default email language'}
          <select value={draft.defaultLanguage??'en'} onChange={e=>{
            const change={defaultLanguage:e.target.value as Brand['defaultLanguage']}
            if(newBrand)setNewBrand({...newBrand,...change})
            else setChanges({...changes,...change})
          }}>
            <option value="en">English</option><option value="zh">廣東話</option>
          </select>
        </label>
        <label>{zh?'電郵簽名':'Email signature'}
          <input maxLength={120} value={draft.signature??''} placeholder={draft.name||brand.name}
            onChange={e=>{
              const change={signature:e.target.value}
              if(newBrand)setNewBrand({...newBrand,...change})
              else setChanges({...changes,...change})
            }}/>
        </label>
        <label>{zh?'避免使用字眼（每行或逗號分隔）':'Banned phrases (one per line or comma-separated)'}
          <textarea disabled={rulesLocked} maxLength={1200} rows={2} value={draft.bannedPhrases??''} onChange={e=>{
            const change={bannedPhrases:e.target.value}
            if(newBrand)setNewBrand({...newBrand,...change})
            else setChanges({...changes,...change})
          }}/>
        </label>
        <label>{zh?'已批准聲明（每行一項；未有批准前唔會作相關承諾）':'Approved claims (one per line; nothing else may be claimed)'}
          <textarea disabled={rulesLocked} maxLength={2000} rows={3} value={draft.approvedClaims??''} placeholder={zh?'例如：ISO 27001 認證':'e.g. ISO 27001 certified'} onChange={e=>{
            const change={approvedClaims:e.target.value}
            if(newBrand)setNewBrand({...newBrand,...change})
            else setChanges({...changes,...change})
          }}/>
        </label>
        {teamRole&&<fieldset className="bos-review-policy" disabled={rulesLocked}>
          <legend>{zh?'審批規則':'Approval rules'}</legend>
          <label><input type="checkbox" checked={draft.approvalPolicy==='separate_reviewer'}
            onChange={event=>changePolicy({approvalPolicy:event.target.checked?'separate_reviewer':'author_allowed'})}/>
            {zh?'草稿作者不可自行批准':'Exclude the draft author from approval'}</label>
          <label><input type="checkbox" checked={!!draft.requireSecondApproval}
            onChange={event=>changePolicy({requireSecondApproval:event.target.checked})}/>
            {zh?'需要兩位不同審閱者批准':'Require two different reviewers'}</label>
          <small>{rulesLocked?(zh?'只有擁有人可更改聲明及審批規則。':'Only owners can change claims and approval rules.'):
            (zh?'更改規則後，現有批准會失效。':'Changing these rules resets approvals for this brand.')}</small>
        </fieldset>}
        <label>{zh?'AI 模型（Go 額度）':'AI model (Go allowance)'}
          <select value={draft.aiModel??'mimo-v2.6-flash'} onChange={e=>{
            const change={aiModel:e.target.value}
            if(newBrand)setNewBrand({...newBrand,...change})
            else setChanges({...changes,...change})
          }}>
            {(models?.length?models:[{
              id:'mimo-v2.6-flash',name:'MiMo-V2.6-Flash',provider:'Xiaomi',zdr:true,training:false,
              chatCompletions:true,inputPricePerM:0.14,outputPricePerM:0.28,goMonthlyLimit:60,
              eligible:true,note:'ZDR verified',
            }]).map(model=><option key={model.id} value={model.id} disabled={!model.eligible}>
              {model.name} · {model.zdr?'ZDR ✓':'ZDR not verified'} · ${model.inputPricePerM}/${model.outputPricePerM} per M · Go limit {model.goMonthlyLimit}
            </option>)}
          </select>
        </label>
        <label>{zh?'每月付費上限（美元）':'Monthly paid-spend ceiling (USD)'}
          <input type="number" disabled={spendingDisabled} min={0} max={100000} step={1} value={spendingDisabled?0:draft.aiBudgetUsd??0}
            onChange={e=>{
              const change={aiBudgetUsd:Math.max(0,Math.floor(Number(e.target.value)||0))}
              if(newBrand)setNewBrand({...newBrand,...change})
              else setChanges({...changes,...change})
            }}/>
        </label>
        <small>{spendingDisabled?(zh?'團隊試用只用本機模擬，已停用付費。':'Team workspaces use local simulation. Spending is disabled.'):
          (zh?'已關閉付費後備，只可用 Go 額度。':'Paid fallback is off. Only the Go allowance is available.')}</small>
      </fieldset>
      <div className="bos-pref-actions">
        {newBrand
          ? <button type="button" onClick={() => setNewBrand(null)}>{zh ? '取消' : 'Cancel'}</button>
          : changed && <button type="button" onClick={() => setChanges({})}>{zh ? '還原' : 'Reset'}</button>}
        <button type="submit" className="bos-pref-primary" disabled={newBrand ? !newBrand.name.trim() : !changed}>
          {newBrand ? (zh ? '建立品牌' : 'Create brand') : (zh ? '儲存檔案' : 'Save profile')}
        </button>
      </div>
    </form>
  )
}

function MemoryEditor({ lang, proposal, onAccept, onDismiss, inline, pilot }: Omit<PromptProps, 'brand'> & { inline?: boolean }) {
  const zh = lang === 'zh'
  const preference = pilot ? classifyPreference(proposal.text) : undefined
  const [draft, setDraft] = useState(preference ? preferenceText[preference.value][lang] : proposal.text)
  const [workspace, setWorkspace] = useState(!inline && proposal.scope === 'workspace')
  const text = draft.trim()
  const channel = text === proposal.text.trim() ? proposal.channel : preferenceChannel(text)
  const choices = preference && preferenceOptions[preference.key].map(value => preferenceText[value][lang])
  return (
    <form className="bos-pref-editor" onSubmit={event => {
      event.preventDefault()
      const item = { id: proposal.id, date: proposal.date, text }
      if (pilot) {
        if (!choices?.includes(text)) return
        const confirmed = canonicalPreference({ ...item, scope: workspace ? 'workspace' : 'brand' }, lang)
        if (confirmed) onAccept(confirmed)
      } else if (text) onAccept({ ...item, ...(channel && { channel }) })
    }}>
      <label>
        <span>{zh ? '偏好' : 'Preference'}</span>
        {choices ? (
          <select autoFocus={!inline} value={draft} onChange={event => setDraft(event.target.value)}>
            {choices.map(label => <option key={label}>{label}</option>)}
          </select>
        ) : (
          <textarea rows={2} required autoFocus={!inline} value={draft} onChange={event => setDraft(event.target.value)} />
        )}
      </label>
      {inline && preference && preference.key !== 'channel' && (
        <label className="bos-pref-scope">
          <input type="checkbox" checked={workspace} onChange={event => setWorkspace(event.target.checked)} />
          {zh ? '套用到我喺呢個工作區嘅所有品牌' : 'Use for all my brands in this workspace'}
        </label>
      )}
      <div className="bos-pref-row">
        {!pilot && <span className="bos-pref-meta" aria-live="polite">
          {channel ? channels[channel][lang] : (zh ? '一般偏好' : 'General preference')}
        </span>}
        <div className="bos-pref-actions">
          <button type="button" onClick={onDismiss}>
            {inline ? (zh ? '只限今次' : 'This chat only') : (zh ? '取消' : 'Cancel')}
          </button>
          <button type="submit" className="bos-pref-primary" disabled={!text}>
            <Check size={15} aria-hidden />
            {inline ? (zh ? '記住' : 'Remember') : (zh ? '儲存' : 'Save')}
          </button>
        </div>
      </div>
    </form>
  )
}

export function MemoryPrompt({ lang, brand, proposal, onAccept, onDismiss, pilot }: PromptProps) {
  if (pilot && !classifyPreference(proposal.text)) return null
  const zh = lang === 'zh'
  const name = brand.name || (zh ? '呢個品牌' : 'this brand')
  return (
    <section className="bos-pref bos-pref-prompt" lang={zh ? 'zh-HK' : 'en'}>
      <h3><Bookmark size={17} aria-hidden />{zh ? '下次都用呢個偏好？' : 'Remember this for future chats?'}</h3>
      <p className="bos-pref-meta">
        {pilot
          ? (zh ? '只供你登入後使用，預設只限「' : 'Private to your signed-in account. By default, only for ')
          : (zh ? '只限本機預覽，得你喺「' : 'Private to you in this local preview for ')}
        <bdi>{name}</bdi>{zh ? '」用到。' : '.'}
      </p>
      <MemoryEditor key={JSON.stringify([brand.id, proposal.id, proposal.text, pilot && lang])} inline pilot={pilot}
        lang={lang} proposal={proposal} onAccept={onAccept} onDismiss={onDismiss} />
    </section>
  )
}

function SavedMemory({ lang, memory, onSave, onForget, pilot, readOnly }: {
  lang: Lang; memory: Memory; onSave: (item: Memory) => void; onForget: () => void; pilot?: boolean; readOnly: boolean
}) {
  const zh = lang === 'zh'
  const [editing, setEditing] = useState(false)
  return (
    <li>
      <div className="bos-pref-meta">
        <time>{memory.date}</time>
        {memory.channel && <> · {channels[memory.channel][lang]}</>}
      </div>
      {editing && !readOnly ? (
        <MemoryEditor key={pilot ? lang : undefined} lang={lang} proposal={memory} pilot={pilot} onDismiss={() => setEditing(false)}
          onAccept={item => { onSave(item); setEditing(false) }} />
      ) : (
        <div className="bos-pref-row">
          <p dir="auto">{memory.text}</p>
          {!readOnly && <div className="bos-pref-actions">
            <button type="button" disabled={pilot && !canonicalPreference(memory, lang)} onClick={() => setEditing(true)}>
              <Pencil size={14} aria-hidden />{zh ? '修改' : 'Edit'}
            </button>
            <button type="button" onClick={onForget}>
              <Trash2 size={14} aria-hidden />{zh ? '忘記' : 'Forget'}
            </button>
          </div>}
        </div>
      )}
    </li>
  )
}

export function BrandSettings(props: SettingsProps) {
  const { brand, lang, enabled, memories, onEnabled, onMemories, pilot, personal = [], onPersonal, documents = [],
    playbookHistory = [], playbookProposal, playbookLibrary = [], playbookSeed, playbookImpact: impact,
    migration, canWrite = true, actorId, onSavePlaybook, onSubmitProposal, onApproveProposal, onRejectProposal,
    onWithdrawProposal, onMigrateDeals, onSaveTemplate, onDeleteTemplate, onImportTemplates,
    onCreateBrandFromTemplate } = props
  const zh = lang === 'zh'
  const name = brand.name || (zh ? '呢個品牌' : 'this brand')
  function preferences(items: Memory[], onChange: SettingsProps['onPersonal'], scope: Memory['scope']) {
    if (!items.length) return <p className="bos-pref-empty">{zh ? '未有儲存嘅偏好。' : 'No saved preferences yet.'}</p>
    return (
      <ul>
        {items.map(memory => (
          <SavedMemory key={memory.id} lang={lang} memory={pilot ? { ...memory, scope } : memory} pilot={pilot}
            readOnly={scope === 'workspace' && !onChange}
            onSave={item => onChange?.(items.map(m => m.id === item.id ? item : m))}
            onForget={() => onChange?.(items.filter(m => m.id !== memory.id))} />
        ))}
      </ul>
    )
  }
  return (
    <div className="bos-pref bos-pref-settings" key={brand.id} lang={zh ? 'zh-HK' : 'en'}>
      <p className="bos-pref-meta bos-pref-private">
        <LockKeyhole size={15} aria-hidden />
        {props.teamRole ? (zh?'此品牌及審批規則由工作區成員共用。':'This brand and its approval rules are shared with workspace members.') : pilot
          ? (zh ? '品牌檔案同偏好只供你登入後使用，唔會同團隊分享。' : 'Your profile and preferences are private to your signed-in account.')
          : (zh ? '檔案同記憶只供你喺本機預覽使用，唔會同團隊分享。' : 'Your profile and memory stay private in this local preview.')}
      </p>
      <section className="bos-pref-onboarding">
        <h3>{zh?'品牌設定檢查表':'Brand setup checklist'}</h3>
        <p className="bos-pref-meta">{zh?'完成以下步驟，令 AI 更準確代表呢個品牌。':'Complete these steps so AI can represent this brand accurately.'}</p>
        <ol>
          {[
            [!!(brand.name&&brand.market&&brand.positioning), zh?'品牌檔案':'Brand profile'],
            [brand.product.split('|').some(item=>item.trim()), zh?'產品目錄':'Products'],
            [!!brand.criteria.trim(), zh?'理想買家及條件':'ICP and buyer criteria'],
            [!!(brand.tone.trim()&&brand.approvedClaims?.trim()), zh?'語氣及已批准聲明':'Voice and approved claims'],
            [!!brand.glossary?.trim(), zh?'譯名對照':'Glossary'],
            [documents.length>0, zh?'品牌文件':'Brand documents'],
          ].map(([done, label]) => <li key={String(label)} data-done={!!done}>{done?'✓':'○'} {label}</li>)}
        </ol>
        <div className="bos-pref-actions">
          {props.onOpenDocuments&&<button type="button" onClick={props.onOpenDocuments}>{zh?'管理品牌文件':'Manage brand documents'}</button>}
          {props.onOpenBuyers&&<button type="button" onClick={props.onOpenBuyers}>{zh?'新增買家':'Add a buyer'}</button>}
          {props.onOpenReply&&<button type="button" onClick={props.onOpenReply}>{zh?'預覽回覆分析':'Preview reply review'}</button>}
        </div>
      </section>
      <section>
        <div className="bos-pref-row">
          <h3>{zh ? '使用品牌記憶' : 'Use brand memory'}</h3>
          <button type="button" className="bos-pref-switch" role="switch" aria-checked={enabled}
            aria-label={zh ? '使用品牌記憶' : 'Use brand memory'} onClick={() => onEnabled(!enabled)} />
        </div>
        <p className="bos-pref-meta">
          {zh ? '只限「' : 'Only for '}<bdi>{name}</bdi>{zh ? '」。' : '. '}
          {pilot
            ? (zh ? '暫停後，新對話會略過品牌同個人偏好，已儲存嘅偏好會保留。' : 'While paused, new chats skip both brand and personal preferences. Saved preferences are kept.')
            : (zh ? '暫停後會保留已儲存嘅偏好。' : 'Pausing keeps your saved preferences.')}
        </p>
        {preferences(memories, onMemories, 'brand')}
      </section>
      {pilot && (
        <section className="bos-pref-personal">
          <h3>{zh ? '個人偏好' : 'Personal preferences'}</h3>
          <p className="bos-pref-meta">{zh ? '適用於你喺呢個工作區嘅所有品牌。' : 'For all your brands in this workspace.'}</p>
          {preferences(personal, onPersonal, 'workspace')}
        </section>
      )}
      <Profile {...props} />
      <PlaybookStudio key={`${brand.id}:${brand.playbookConfig?.version ?? 0}:${brand.playbookConfig?.base ?? brand.playbook ?? 'wholesale'}:${playbookHistory.length}:${lang}:${playbookProposal?.id ?? ''}:${playbookProposal?.createdAt ?? ''}:${playbookSeed ? 'seed' : 'noseed'}`}
        lang={lang} brand={brand} history={playbookHistory} teamRole={props.teamRole} canWrite={canWrite}
        actorId={actorId} onSavePlaybook={onSavePlaybook} proposal={playbookProposal}
        library={playbookLibrary} seedDraft={playbookSeed} impact={impact} learning={props.learning} migration={migration}
        onSubmitProposal={onSubmitProposal} onApproveProposal={onApproveProposal}
        onRejectProposal={onRejectProposal} onWithdrawProposal={onWithdrawProposal}
        onMigrateDeals={onMigrateDeals} onSaveTemplate={onSaveTemplate} onDeleteTemplate={onDeleteTemplate}
        onImportTemplates={onImportTemplates} onCreateBrandFromTemplate={onCreateBrandFromTemplate} />
    </div>
  )
}

type PlaybookStudioProps = {
  lang: Lang
  brand: Brand
  history?: PlaybookConfig[]
  proposal?: PlaybookProposal
  library?: PlaybookTemplate[]
  seedDraft?: PlaybookConfig
  impact?: PlaybookImpactSummary
  learning?: OutcomeLearning
  migration?: { targetVersion?: number; items: MigrationItem[] }
  teamRole?: 'owner' | 'editor' | 'viewer'
  canWrite?: boolean
  actorId?: string
  onSavePlaybook?: (brand: Brand, history: PlaybookConfig[]) => void
  onSubmitProposal?: (config: PlaybookConfig, note?: string) => void
  onApproveProposal?: (config?: PlaybookConfig) => void
  onRejectProposal?: () => void
  onWithdrawProposal?: () => void
  onMigrateDeals?: (ids: string[]) => void
  onSaveTemplate?: (draft: PlaybookConfig, name: string, summary: string) => void
  onDeleteTemplate?: (id: string) => void
  onImportTemplates?: (items: Omit<PlaybookTemplate, 'id' | 'createdBy' | 'createdAt'>[]) => void
  onCreateBrandFromTemplate?: (template: PlaybookTemplate) => void
}

const playbookToggle = <T,>(list: T[], value: T) => list.includes(value) ? list.filter(item => item !== value) : [...list, value]
const playbookClosed = new Set<PlaybookStage>(['won', 'lost'])
const playbookFixedStages = new Set<PlaybookStage>(['identified', 'won', 'lost'])

function playbookIssueText(issue: string | null, zh: boolean) {
  if (!issue) return ''
  const messages: Record<string, [string, string]> = {
    profile_required: ['請填寫 Playbook 名稱及摘要。', 'Enter a playbook name and summary.'],
    stages_required: ['需保留已識別、已成交及未能成交階段。', 'Keep the identified, won and lost stages.'],
    cadence_required: ['節奏必須包括四個電郵步驟。', 'Cadence needs four email steps.'],
    cadence_days: ['第 1 步可設 0–30 個工作天；第 2–4 步需設 1–30 個工作天。',
      'Step 1 accepts 0–30 working days; steps 2–4 need 1–30 working days.'],
    cadence_copy: ['請填寫每步嘅目標及問題。', 'Enter a goal and question for every step.'],
    cadence_stage_copy: ['每步最多四個階段專用字眼，階段不可重複或隱藏。',
      'Each step allows up to four stage variants using unique visible stages.'],
    cadence_stops: ['節奏只可選擇可見且未有結束嘅階段作額外停止點。',
      'Stage stop conditions must use unique visible, non-closed stages.'],
    stage_label: ['請為每個可見階段填寫標籤。', 'Enter labels for every visible stage.'],
    stage_gaps: ['已成交及未能成交階段不可設定待確認資料。', 'Won and lost stages cannot have qualification gaps.'],
    gap_copy: ['請填寫每項待確認資料嘅下一步及問題。', 'Enter an action and question for every qualification gap.'],
    template_required: ['請填寫所有訊息範本。', 'Fill in every message template.'],
    template_placeholder: ['範本只可使用 {opportunity} 欄位；買家名稱同簽名會自動保留。',
      'Templates may only use {opportunity}; buyer names and signatures stay protected.'],
  }
  return (messages[issue] ?? [issue, issue])[zh ? 0 : 1]
}

export function PlaybookStudio({ lang, brand, history = [], proposal, library = [], seedDraft, impact, migration,
  learning,
  teamRole, canWrite = true, actorId, onSavePlaybook, onSubmitProposal, onApproveProposal, onRejectProposal,
  onWithdrawProposal, onMigrateDeals, onSaveTemplate, onDeleteTemplate, onImportTemplates,
  onCreateBrandFromTemplate }: PlaybookStudioProps) {
  const zh = lang === 'zh'
  const owner = (teamRole ? teamRole === 'owner' : true) && canWrite
  const [draft, setDraft] = useState<PlaybookConfig>(() =>
    proposal ? playbookDraftFromConfig(proposal.config, lang)
      : seedDraft ? playbookDraftFromConfig(seedDraft, lang)
        : playbookDraftFromBrand(brand, lang))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [proposalNote, setProposalNote] = useState(proposal?.note ?? '')
  const [migrateSelected, setMigrateSelected] = useState<string[]>([])
  const [templateError, setTemplateError] = useState('')
  const importRef = useRef<HTMLInputElement>(null)
  const proposalRef = useRef<HTMLElement>(null)
  const rootRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!proposal) return
    const frame = requestAnimationFrame(() => proposalRef.current?.scrollIntoView({ block: 'start' }))
    return () => cancelAnimationFrame(frame)
  }, [proposal?.id, proposal?.createdAt])
  const preview = playbookPreview(draft, brand, lang)
  const activeVersion = brand.playbookConfig?.version
  const nextVersion = nextPlaybookVersion(brand, history)
  const baseConfig = brand.playbookConfig ? playbookDraftFromConfig(brand.playbookConfig, lang)
    : defaultPlaybookDraft(brandPlaybook(brand), lang)
  const proposalDraft = proposal ? playbookDraftFromConfig(proposal.config, lang) : undefined
  const proposalDiff = proposal && proposalDraft ? playbookDiff(baseConfig, proposalDraft) : undefined
  const proposalStale = !!proposal && (proposal.baseVersion !== (activeVersion ?? null)
    || proposal.config.version !== nextVersion)
  const warnings = playbookWarnings(draft, brand)
  const canPropose = !owner && canWrite && !!onSubmitProposal
  const migrationItems = migration?.items ?? []
  const gapList = gapsFor(draft.base)
  const visibleStages = stagesFor(draft).filter(stage => draft.visibleStages.includes(stage))
  const stageOrder = Object.keys(stages) as PlaybookStage[]
  const base = draft.base

  function patch(change: Partial<PlaybookConfig>) {
    setDraft({ ...draft, ...change })
    setError('')
    setNotice('')
  }

  function changeBase(value: Playbook) {
    const fresh = defaultPlaybookDraft(value, lang)
    const defaultsBefore = [defaultPlaybookDraft(draft.base, 'en').summary, defaultPlaybookDraft(draft.base, 'zh').summary]
    const summary = !draft.summary.trim() || defaultsBefore.includes(draft.summary.trim()) ? fresh.summary : draft.summary
    setDraft({ ...fresh, name: draft.name.trim() || fresh.name, summary })
    setError('')
    setNotice('')
  }

  function toggleStage(stage: PlaybookStage) {
    if (playbookFixedStages.has(stage)) return
    const visible = playbookToggle(draft.visibleStages, stage)
    patch({
      visibleStages: stageOrder.filter(item => visible.includes(item)),
      stageLabels: draft.stageLabels[stage] ? draft.stageLabels
        : { ...draft.stageLabels, [stage]: { ...stages[stage] } },
      stageGaps: draft.stageGaps[stage] ? draft.stageGaps
        : { ...draft.stageGaps, [stage]: defaultGapsFor(base, stage) },
    })
  }

  function changeGap(stage: PlaybookStage, gap: PlaybookGap) {
    patch({ stageGaps: { ...draft.stageGaps, [stage]: playbookToggle(draft.stageGaps[stage] ?? [], gap) } })
  }

  function changeCadence(index: number, change: Partial<PlaybookConfig['cadence'][number]>) {
    patch({ cadence: draft.cadence.map((item, position) => position === index ? { ...item, ...change } : item) })
  }

  function changeStageCopy(index: number, stageCopy: PlaybookConfig['cadence'][number]['stageCopy']) {
    changeCadence(index, { stageCopy })
  }

  function changeCadenceStop(stage: PlaybookStage, checked: boolean) {
    const current = draft.cadenceStops ?? []
    patch({ cadenceStops: checked ? [...new Set([...current, stage])] : current.filter(item => item !== stage) })
  }

  function changeTemplate(kind: 'followup' | 'objection', field: 'subject' | 'opening', language: 'en' | 'zh', value: string) {
    const templates = {
      ...draft.templates,
      [kind]: {
        ...draft.templates[kind],
        [field]: { ...draft.templates[kind][field], [language]: value },
      },
    }
    patch({ templates })
  }

  function publish() {
    if (!owner || !onSavePlaybook) return
    const issue = playbookDraftIssue(draft)
    if (issue) { setError(playbookIssueText(issue, zh)); return }
    const version = nextPlaybookVersion(brand, history)
    const config = publishablePlaybookDraft(draft, version, actorId ?? 'session', new Date().toISOString())
    onSavePlaybook({ ...brand, playbook: config.base, playbookConfig: config }, [...history, config])
    setNotice(zh ? `已發佈 v${version}` : `Published v${version}`)
  }

  function reloadProposal() {
    if (!proposal) return
    setDraft(playbookDraftFromConfig(proposal.config, lang))
    setError('')
    setNotice(zh ? '已重新載入待審批提案。' : 'Pending proposal reloaded into the editor.')
  }

  function approveProposal() {
    if (!owner || !proposal || !onApproveProposal) return
    const issue = playbookDraftIssue(draft)
    if (issue) { setError(playbookIssueText(issue, zh)); return }
    const version = nextPlaybookVersion(brand, history)
    const candidate = publishablePlaybookDraft(draft, version, actorId ?? 'session', new Date().toISOString())
    onApproveProposal(candidate)
  }

  function saveAsTemplate() {
    if (!onSaveTemplate || !canWrite) return
    const issue = playbookDraftIssue(draft)
    if (issue) { setError(playbookIssueText(issue, zh)); return }
    onSaveTemplate(draft, draft.name, draft.summary)
    setError('')
    setNotice(zh ? '已儲存至 Playbook 資料庫' : 'Saved to the playbook library')
  }

  function submitProposal() {
    if (!canPropose || !onSubmitProposal) return
    const issue = playbookDraftIssue(draft)
    if (issue) { setError(playbookIssueText(issue, zh)); return }
    const candidate = publishablePlaybookDraft(draft, nextVersion, actorId ?? 'session', new Date().toISOString())
    onSubmitProposal(candidate, proposalNote)
    setError('')
    setNotice(zh ? '已儲存 Playbook 提案' : 'Playbook proposal saved')
  }

  async function importTemplatesFile(file: File | undefined) {
    if (!file || !onImportTemplates || !canWrite) return
    setTemplateError('')
    try {
      const parsed = parsePlaybookTemplateImport(JSON.parse(await file.text()))
      onImportTemplates(parsed)
      setNotice(zh ? `已匯入 ${parsed.length} 個 Playbook 範本` : `Imported ${parsed.length} playbook templates`)
    } catch {
      setTemplateError(zh ? '範本 JSON 格式無效。' : 'That template JSON is not valid.')
    }
  }

  function applyTemplate(template: PlaybookTemplate) {
    setDraft(playbookDraftFromTemplate(template, lang))
    setError('')
    setNotice(zh ? `已載入範本「${template.name}」` : `Loaded template “${template.name}”`)
  }

  function toggleMigration(id: string) {
    setMigrateSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  }

  function migrateSelectedNow() {
    if (!onMigrateDeals || !canWrite) return
    const eligible = new Set(migrationItems.filter(item => item.eligible).map(item => item.dealId))
    const ids = migrateSelected.filter(id => eligible.has(id))
    if (!ids.length) return
    onMigrateDeals(ids)
    setMigrateSelected([])
    setNotice(zh ? `已遷移 ${ids.length} 個商機` : `Moved ${ids.length} opportunities`)
  }

  function warningText(code: string) {
    const messages: Record<string, [string, string]> = {
      banned_phrase: ['包含品牌避免使用字眼。', 'Contains a brand banned phrase.'],
      claim_review: ['可能包含未列入已批准聲明嘅承諾字眼。', 'Contains a claim term not listed in approved claims.'],
      language_mismatch: ['部分英文／中文欄位語言可能不符。', 'Some English or Chinese copy may be in the wrong language.'],
      question_punctuation: ['問題欄位應以問號結尾。', 'Question fields should end with a question mark.'],
      missing_opportunity_token: ['跟進主旨或開頭缺少 {opportunity} 欄位。', 'Follow-up subject or opening is missing {opportunity}.'],
    }
    return (messages[code] ?? [code, code])[zh ? 0 : 1]
  }

  const proposalChanges = proposalDiff ? [
    ...(proposalDiff.baseChanged ? [zh ? '基礎流程已更改' : 'Base pack changed'] : []),
    ...(proposalDiff.profileChanged ? [zh ? '名稱或摘要已更改' : 'Name or summary changed'] : []),
    ...(proposalDiff.stagesAdded.length ? [zh ? `新增階段：${proposalDiff.stagesAdded.map(stage => stages[stage][lang]).join('、')}`
      : `Stages added: ${proposalDiff.stagesAdded.map(stage => stages[stage].en).join(', ')}`] : []),
    ...(proposalDiff.stagesRemoved.length ? [zh ? `移除階段：${proposalDiff.stagesRemoved.map(stage => stages[stage][lang]).join('、')}`
      : `Stages removed: ${proposalDiff.stagesRemoved.map(stage => stages[stage].en).join(', ')}`] : []),
    ...(proposalDiff.stageLabelsChanged.length ? [zh ? `階段標籤：${proposalDiff.stageLabelsChanged.map(stage => stages[stage][lang]).join('、')}`
      : `Stage labels: ${proposalDiff.stageLabelsChanged.map(stage => stages[stage].en).join(', ')}`] : []),
    ...(proposalDiff.stageGapsChanged.length ? [zh ? `資格要求：${proposalDiff.stageGapsChanged.map(stage => stages[stage][lang]).join('、')}`
      : `Qualification gaps: ${proposalDiff.stageGapsChanged.map(stage => stages[stage].en).join(', ')}`] : []),
    ...(proposalDiff.gapActionsChanged.length ? [zh ? `下一步用語：${proposalDiff.gapActionsChanged.map(gap => gaps[gap][lang]).join('、')}`
      : `Next actions: ${proposalDiff.gapActionsChanged.map(gap => gaps[gap].en).join(', ')}`] : []),
    ...(proposalDiff.gapQuestionsChanged.length ? [zh ? `問題用語：${proposalDiff.gapQuestionsChanged.map(gap => gaps[gap][lang]).join('、')}`
      : `Questions: ${proposalDiff.gapQuestionsChanged.map(gap => gaps[gap].en).join(', ')}`] : []),
    ...(proposalDiff.cadenceChanged.length ? [zh ? `節奏步驟：${proposalDiff.cadenceChanged.join('、')}`
      : `Cadence steps: ${proposalDiff.cadenceChanged.join(', ')}`] : []),
    ...(proposalDiff.cadenceStopsChanged ? [zh ? '節奏停止條件已更改' : 'Cadence stop conditions changed'] : []),
    ...(proposalDiff.templatesChanged.length ? [zh ? `訊息範本：${proposalDiff.templatesChanged.map(kind => kind === 'followup' ? '跟進' : '回應').join('、')}`
      : `Message templates: ${proposalDiff.templatesChanged.join(', ')}`] : []),
  ] : []

  const migrationFlagText = (flag: string) => ({
    stage_hidden: zh ? '目前階段不在新版本' : 'Current stage is hidden in the target version',
    gaps_changed: zh ? '待確認資料不同' : 'Qualification gaps differ',
    cadence_changed: zh ? '跟進節奏不同' : 'Cadence differs',
    templates_changed: zh ? '訊息範本不同' : 'Message wording differs',
  }[flag] ?? flag)

  const impactSummary = (version: number | null) => {
    const row = impact?.versions.find(item => item.version === version)
    if (!row) return ''
    if (!row.opportunities) return zh ? '未有商機' : 'No opportunities yet'
    return `${row.opportunities} ${zh ? '商機' : row.opportunities === 1 ? 'opportunity' : 'opportunities'}`
      + ` · ${row.outreach} ${zh ? '次外聯' : row.outreach === 1 ? 'outreach attempt' : 'outreach attempts'}`
      + (row.eligible ? ` · ${row.replyRate}% ${zh ? '回覆率' : 'response'}`
        : ` · ${zh ? '至少需要 3 個商機及 3 次外聯' : 'Needs 3 opportunities with outreach'}`)
  }

  function rollback(version: PlaybookConfig) {
    if (!owner || !onSavePlaybook) return
    onSavePlaybook({ ...brand, playbook: version.base, playbookConfig: version }, [...history])
    setNotice(zh ? `已還原至 v${version.version}` : `Rolled back to v${version.version}`)
  }

  function reset() {
    setDraft(proposal ? playbookDraftFromConfig(proposal.config, lang) : playbookDraftFromBrand(brand, lang))
    setError('')
    setNotice('')
  }

  function jumpTo(section: string) {
    rootRef.current?.querySelector(`[data-playbook-section="${section}"]`)
      ?.scrollIntoView({behavior: 'smooth', block: 'start'})
  }

  function stageLabelForStage(config: PlaybookConfig, stage: PlaybookStage) {
    return config.stageLabels[stage]?.[lang]?.trim() || stages[stage][lang]
  }

  function recommendationText(item: LearningRecommendation) {
    const label = item.kind === 'stage' ? stageLabelForStage(draft, item.key as PlaybookStage)
      : item.kind === 'touch' ? (zh ? `第 ${item.key} 步` : `Step ${item.key}`)
        : outcomeReasonLabels[item.key as OutcomeReason]?.[lang] ?? item.key
    const metric = `${item.responses}/${item.sample} (${item.rate}%)`
    if (item.kind === 'reason')
      return item.direction === 'gap'
        ? `${label} · ${zh ? '出現於結果' : 'observed in outcomes'} ${metric} · ${zh ? '可考慮在下一版加入更清晰嘅資格問題。' : 'Consider a clearer qualification question in the next revision.'}`
        : `${label} · ${metric} · ${zh ? '可考慮保留相關說法作下一版參考。' : 'Consider keeping this wording as a reference for the next revision.'}`
    return item.direction === 'gap'
      ? `${label} · ${metric} · ${zh ? '可考慮針對性改善下一版字眼。' : 'Consider a targeted wording improvement in the next revision.'}`
      : `${label} · ${metric} · ${zh ? '可考慮作下一版參考，唔代表因果。' : 'Consider as a next-revision reference; not causation.'}`
  }

  return <section ref={rootRef} className="bos-playbook" aria-label="Playbook Studio" lang={zh ? 'zh-HK' : 'en'}>
    <header className="bos-playbook-head">
      <div>
        <h3>Playbook Studio</h3>
        <p className="bos-pref-meta">
          {zh ? '品牌專屬嘅階段、跟進節奏同訊息版本。發佈後新商機先用新版本，舊商機保持原本版本。'
            : 'Brand-specific stages, cadence and message versions. New opportunities use the latest published version; existing opportunities keep their pinned version.'}
        </p>
      </div>
      <span className="bos-playbook-badge" data-active-version={activeVersion ?? ''}>
        {brand.playbookConfig ? `${brand.playbookConfig.name} · v${brand.playbookConfig.version}`
          : (zh ? '內建 ' + playbookBaseLabels[brandPlaybook(brand)][lang] : 'Built-in ' + playbookBaseLabels[brandPlaybook(brand)][lang])}
      </span>
    </header>
    <p className="bos-pref-meta bos-playbook-protected">
      <ShieldCheck size={15} aria-hidden />
      {zh ? '買家名稱、已批准簽名、來源證據同審批規則會自動保留；範本只可使用 {opportunity}。'
        : 'Buyer names, approved signatures, source evidence and approval rules are preserved automatically. Templates may only use {opportunity}.'}
    </p>
    <nav className="bos-playbook-jumps" aria-label={zh ? 'Playbook 章節' : 'Playbook sections'}>
      {([
        ['basics', zh ? '版本設定' : 'Settings'],
        ['stages', zh ? '階段' : 'Stages'],
        ['gaps', zh ? '資格' : 'Qualification'],
        ['wording', zh ? '用語' : 'Wording'],
        ['cadence', zh ? '節奏' : 'Cadence'],
        ['templates', zh ? '範本' : 'Templates'],
        ['preview', zh ? '預覽' : 'Preview'],
        ['history', zh ? '版本紀錄' : 'History'],
      ] as const).map(([section, label]) =>
        <button type="button" key={section} onClick={() => jumpTo(section)}>{label}</button>)}
    </nav>
    {!owner && <p className="bos-playbook-notice" role="status">
      {zh ? '只有工作區擁有人可以發佈或還原 Playbook；你仍然可以編輯及預覽草稿。'
        : 'Only the workspace owner can publish or roll back a playbook. Local editing and preview remain available.'}
    </p>}
    {error && <p className="bos-playbook-error" role="alert">{error}</p>}
    {notice && <p className="bos-playbook-notice" role="status">{notice}</p>}
    {seedDraft && <p className="bos-playbook-notice" role="status">
      {zh ? '已從 Playbook 範本建立獨立草稿；可先預覽，再發佈為此品牌 v1。'
        : 'Independent draft created from a playbook template. Preview locally, then publish as this brand’s v1.'}
    </p>}
    {proposal && <section ref={proposalRef} className="bos-playbook-proposal"
      data-playbook-proposal aria-label={zh ? '待審批 Playbook 提案' : 'Pending playbook proposal'}
      data-stale={proposalStale}>
      <header>
        <div>
          <h4>{zh ? `待審批提案 · v${proposal.config.version}` : `Pending proposal · v${proposal.config.version}`}</h4>
          <small>{proposal.authorName ?? proposal.authorId} · {proposal.createdAt}</small>
        </div>
        <span className="bos-playbook-badge">{proposal.baseVersion === null
          ? (zh ? '基於內建流程' : 'Based on built-in')
          : (zh ? `基於 v${proposal.baseVersion}` : `Based on v${proposal.baseVersion}`)}</span>
      </header>
      {proposal.note && <p>{proposal.note}</p>}
      {proposalChanges.length ? <ul className="bos-playbook-diff">{proposalChanges.map(change =>
        <li key={change}>{change}</li>)}</ul>
        : <p className="bos-pref-meta">{zh ? '提案與目前版本相同。' : 'Proposal matches the active configuration.'}</p>}
      {proposalStale && <p role="alert" className="bos-playbook-error">
        {zh ? '提案已過時：目前版本或歷史已更改，請重新提交後再批准。'
          : 'This proposal is stale against the current active version or history. Resubmit it before approval.'}
      </p>}
      <div className="bos-playbook-actions">
        <button type="button" data-reload-proposal onClick={reloadProposal}>
          <RotateCcw size={15} aria-hidden />{zh ? '重新載入提案' : 'Reload proposal'}
        </button>
        {owner && onApproveProposal && <button type="button" className="bos-pref-primary"
          disabled={proposalStale} onClick={approveProposal}>
          <Check size={15} aria-hidden />{zh ? '批准提案' : 'Approve proposal'}
        </button>}
        {owner && onRejectProposal && <button type="button" onClick={onRejectProposal}>
          {zh ? '拒絕提案' : 'Reject proposal'}
        </button>}
        {!owner && proposal.authorId === actorId && onWithdrawProposal && <button type="button" onClick={onWithdrawProposal}>
          {zh ? '撤回提案' : 'Withdraw proposal'}
        </button>}
      </div>
    </section>}
    {warnings.length > 0 && <section className="bos-playbook-qa" aria-label="Template QA">
      <h4>{zh ? '範本檢查' : 'Template QA'}</h4>
      <ul>{warnings.map(code => <li key={code} data-warning={code}>{warningText(code)}</li>)}</ul>
    </section>}

    <fieldset className="bos-playbook-form" disabled={!canWrite} data-playbook-section="basics">
      <legend>{zh ? '版本設定' : 'Version settings'}</legend>
      <div className="bos-playbook-grid">
        <label>{zh ? '名稱' : 'Name'}
          <input value={draft.name} maxLength={240} onChange={event => patch({ name: event.target.value })} />
        </label>
        <label>{zh ? '基礎流程' : 'Base pack'}
          <select value={draft.base} disabled={!!brand.playbookConfig && !owner}
            onChange={event => changeBase(event.target.value as Playbook)}>
            {(Object.keys(playbookBaseLabels) as Playbook[]).map(key =>
              <option key={key} value={key}>{playbookBaseLabels[key][lang]}</option>)}
          </select>
        </label>
        <label className="bos-playbook-wide">{zh ? '摘要' : 'Summary'}
          <input value={draft.summary} maxLength={240} onChange={event => patch({ summary: event.target.value })} />
        </label>
      </div>

      <fieldset className="bos-playbook-block" data-playbook-section="stages">
        <legend>{zh ? '階段選擇及標籤' : 'Stages and labels'}</legend>
        <div className="bos-playbook-stages">
          {stageOrder.map(stage => {
            const checked = draft.visibleStages.includes(stage)
            const label = draft.stageLabels[stage] ?? stages[stage]
            return <div key={stage} className="bos-playbook-stage" data-visible={checked}>
              <label className="bos-playbook-check">
                <input type="checkbox" checked={checked} disabled={playbookFixedStages.has(stage)}
                  aria-label={(zh ? '顯示階段 ' : 'Show stage ') + stages[stage][lang]}
                  onChange={() => toggleStage(stage)} />
                <span>{stages[stage][lang]}</span>
              </label>
              {checked && <div className="bos-playbook-pair">
                <input aria-label={(zh ? '英文階段標籤 ' : 'English stage label ') + stages[stage].en}
                  value={label.en} maxLength={240} placeholder={stages[stage].en}
                  onChange={event => patch({ stageLabels: { ...draft.stageLabels, [stage]: { ...label, en: event.target.value } } })} />
                <input aria-label={(zh ? '中文階段標籤 ' : 'Chinese stage label ') + stages[stage].zh}
                  value={label.zh} maxLength={240} placeholder={stages[stage].zh}
                  onChange={event => patch({ stageLabels: { ...draft.stageLabels, [stage]: { ...label, zh: event.target.value } } })} />
              </div>}
            </div>
          })}
        </div>
      </fieldset>

      <fieldset className="bos-playbook-block" data-playbook-section="gaps">
        <legend>{zh ? '待確認資料（每個階段的資格判斷）' : 'Qualification gaps per stage'}</legend>
        <div className="bos-playbook-disclosures">
          {visibleStages.filter(stage => !playbookClosed.has(stage)).map(stage => {
            const selected = draft.stageGaps[stage] ?? []
            return <details key={stage}>
              <summary>{stageLabelForStage(draft, stage)} · {selected.length} {zh ? '項' : selected.length === 1 ? 'gap' : 'gaps'}</summary>
              <div className="bos-playbook-chips">
                {gapList.map(gap => <label key={gap} className="bos-playbook-chip">
                  <input type="checkbox" checked={selected.includes(gap)}
                    aria-label={`${stages[stage][lang]} · ${gaps[gap][lang]}`}
                    onChange={() => changeGap(stage, gap)} />
                  <span>{gaps[gap][lang]}</span>
                </label>)}
              </div>
            </details>
          })}
        </div>
      </fieldset>

      <fieldset className="bos-playbook-block" data-playbook-section="wording">
        <legend>{zh ? '問題同下一步用語' : 'Questions and next actions'}</legend>
        <div className="bos-playbook-disclosures">
          {gapList.map(gap => <details key={gap} open={gap === gapList[0]}>
            <summary>{gaps[gap][lang]}</summary>
            <div className="bos-playbook-copy-grid">
              {(['en', 'zh'] as const).map(language => <div key={language} className="bos-playbook-copy">
                <label>{language === 'en' ? 'Next action (English)' : '下一步（中文）'}
                  <input value={draft.gapActions[gap]?.[language] ?? ''} maxLength={240}
                    aria-label={(language === 'en' ? 'Next action English ' : 'Next action Chinese ') + gaps[gap].en}
                    onChange={event => patch({ gapActions: { ...draft.gapActions,
                      [gap]: { ...(draft.gapActions[gap] ?? { en: '', zh: '' }), [language]: event.target.value } } })} />
                </label>
                <label>{language === 'en' ? 'Question (English)' : '問題（中文）'}
                  <input value={draft.gapQuestions[gap]?.[language] ?? ''} maxLength={240}
                    aria-label={(language === 'en' ? 'Question English ' : 'Question Chinese ') + gaps[gap].en}
                    onChange={event => patch({ gapQuestions: { ...draft.gapQuestions,
                      [gap]: { ...(draft.gapQuestions[gap] ?? { en: '', zh: '' }), [language]: event.target.value } } })} />
                </label>
              </div>)}
            </div>
          </details>)}
        </div>
      </fieldset>

      <fieldset className="bos-playbook-block" data-playbook-section="cadence">
        <legend>{zh ? '四步跟進節奏' : 'Four-step cadence'}</legend>
        <ol className="bos-playbook-cadence">
          {draft.cadence.map((item, index) => <li key={index}>
            <div className="bos-playbook-step-head">
              <strong>{zh ? `第 ${index + 1} 步` : `Step ${index + 1}`}</strong>
              <label>{zh ? '工作天' : 'Working days'}
                <input type="number" min={index === 0 ? 0 : 1} max={30} value={item.afterDays}
                  aria-label={`Cadence step ${index + 1} days`}
                  onChange={event => changeCadence(index, { afterDays: Number(event.target.value) })} />
              </label>
            </div>
            <div className="bos-playbook-copy-grid">
              {(['en', 'zh'] as const).map(language => <div key={language} className="bos-playbook-copy">
                <label>{language === 'en' ? 'Goal (English)' : '目標（中文）'}
                  <input value={item.goal[language]} maxLength={240}
                    aria-label={`Cadence step ${index + 1} goal ${language}`}
                    onChange={event => changeCadence(index, { goal: { ...item.goal, [language]: event.target.value } })} />
                </label>
                <label>{language === 'en' ? 'Question (English)' : '問題（中文）'}
                  <input value={item.question[language]} maxLength={240}
                    aria-label={`Cadence step ${index + 1} question ${language}`}
                    onChange={event => changeCadence(index, { question: { ...item.question, [language]: event.target.value } })} />
                </label>
              </div>)}
            </div>
            {(() => {
              const variants = item.stageCopy ?? []
              const stageChoices = visibleStages.filter(stage => !playbookClosed.has(stage))
              const used = new Set(variants.map(variant => variant.stage))
              const available = stageChoices.filter(stage => !used.has(stage))
              return <details className="bos-playbook-stagecopy" data-stage-copy={variants.length}>
                <summary>{zh ? '階段專用字眼' : 'Stage-aware wording'} · {variants.length}</summary>
                {variants.map((variant, variantIndex) => <div key={variantIndex} className="bos-playbook-variant">
                  <div className="bos-playbook-step-head">
                    <label>{zh ? '階段' : 'Stage'}
                      <select value={variant.stage} aria-label={`Cadence step ${index + 1} stage variant ${variantIndex + 1}`}
                        onChange={event => changeStageCopy(index, variants.map((entry, position) =>
                          position === variantIndex ? { ...entry, stage: event.target.value as PlaybookStage } : entry))}>
                        {stageChoices.filter(stage => !variants.some((entry, position) =>
                          position !== variantIndex && entry.stage === stage))
                          .map(stage => <option key={stage} value={stage}>{stageLabelForStage(draft, stage)}</option>)}
                      </select>
                    </label>
                    <button type="button" className="g-link" onClick={() =>
                      changeStageCopy(index, variants.filter((_, position) => position !== variantIndex))}>
                      {zh ? '移除' : 'Remove'}
                    </button>
                  </div>
                  <div className="bos-playbook-copy-grid">
                    {(['en', 'zh'] as const).map(language => <div key={language} className="bos-playbook-copy">
                      <label>{language === 'en' ? 'Stage goal (English)' : '階段目標（中文）'}
                        <input value={variant.goal[language]} maxLength={240}
                          aria-label={`Cadence step ${index + 1} variant ${variantIndex + 1} goal ${language}`}
                          onChange={event => changeStageCopy(index, variants.map((entry, position) =>
                            position === variantIndex ? { ...entry, goal: { ...entry.goal, [language]: event.target.value } } : entry))}/>
                      </label>
                      <label>{language === 'en' ? 'Stage question (English)' : '階段問題（中文）'}
                        <input value={variant.question[language]} maxLength={240}
                          aria-label={`Cadence step ${index + 1} variant ${variantIndex + 1} question ${language}`}
                          onChange={event => changeStageCopy(index, variants.map((entry, position) =>
                            position === variantIndex ? { ...entry, question: { ...entry.question, [language]: event.target.value } } : entry))}/>
                      </label>
                    </div>)}
                  </div>
                </div>)}
                {available.length > 0 && variants.length < 4 && <button type="button" className="g-link"
                  aria-label={`Add stage wording step ${index + 1}`}
                  onClick={() => {
                    const stage = available[0]
                    changeStageCopy(index, [...variants, {
                      stage, goal: { ...item.goal }, question: { ...item.question },
                    }])
                  }}>{zh ? '加入階段字眼' : 'Add stage wording'}</button>}
              </details>
            })()}
          </li>)}
        </ol>
        <div className="bos-playbook-stops" data-cadence-stops>
          <h4>{zh ? '停止條件' : 'Stop conditions'}</h4>
          <small>{zh ? '買家有回覆、要求停止聯絡、已成交／未能成交或四步完成時一律停止。'
            : 'Always stops on buyer reply, opt-out, won/lost or after four touches.'}</small>
          <div className="bos-playbook-chips">
            {visibleStages.filter(stage => stage !== 'identified' && !playbookClosed.has(stage)).map(stage =>
              <label key={stage} className="bos-playbook-chip">
                <input type="checkbox" checked={(draft.cadenceStops ?? []).includes(stage)}
                  onChange={event => changeCadenceStop(stage, event.target.checked)}/>
                {stageLabelForStage(draft, stage)}
              </label>)}
          </div>
          <small className="bos-pref-meta">{zh ? '亦可在指定銷售階段停止節奏（只作模擬）。'
            : 'Optionally stop the sequence at a chosen sales stage (simulation only).'}</small>
        </div>
      </fieldset>

      <fieldset className="bos-playbook-block" data-playbook-section="templates">
        <legend>{zh ? '可編輯跟進及回應範本' : 'Editable follow-up and objection templates'}</legend>
        {(['followup', 'objection'] as const).map(kind => <div key={kind} className="bos-playbook-templates">
          <h4>{kind === 'followup' ? (zh ? '跟進信' : 'Follow-up') : (zh ? '回應異議' : 'Objection reply')}</h4>
          {(['subject', 'opening'] as const).map(field => <div key={field} className="bos-playbook-copy-grid">
            {(['en', 'zh'] as const).map(language => <label key={language}>
              {field === 'subject' ? (language === 'en' ? 'Subject (English)' : '主旨（中文）')
                : (language === 'en' ? 'Opening (English)' : '開頭（中文）')}
              <input value={draft.templates[kind][field][language]} maxLength={240}
                aria-label={`${kind === 'followup' ? (zh ? '跟進' : 'Follow-up') : (zh ? '回應' : 'Objection')} ${field} ${language}`}
                onChange={event => changeTemplate(kind, field, language, event.target.value)} />
            </label>)}
          </div>)}
        </div>)}
        <small className="bos-pref-meta">{zh ? '可使用 {opportunity}；其他 {…} 欄位會被拒絕。'
          : 'You may use {opportunity}; any other {…} field is rejected.'}</small>
      </fieldset>
    </fieldset>

    <section className="bos-playbook-preview" data-playbook-section="preview" aria-label={zh ? '四輪模擬預覽' : 'Four-turn simulation preview'}>
      <header>
        <h4>{zh ? '四輪模擬預覽' : 'Four-turn simulation preview'}</h4>
        <small>{zh ? '只在此頁計算 · 不呼叫模型 · 不寄出電郵' : 'Local only · no model call · no email sent'}</small>
      </header>
      {warnings.length > 0 && <p className="bos-playbook-warning-note" data-warning-count={warnings.length}>
        {zh ? `範本檢查有 ${warnings.length} 項提示；請在上方核對。`
          : `${warnings.length} template QA warning${warnings.length === 1 ? '' : 's'}; review above.`}
      </p>}
      <p className="bos-pref-meta" data-preview-stops>
        {zh ? '停止條件：買家回覆 · 停止聯絡 · 成交／失敗 · 四步完成' : 'Stops: buyer reply · opt-out · won/lost · four touches'}
        {preview.stopStages.length ? ` · ${preview.stopStages.map(stage => stageLabelForStage(draft, stage)).join(' · ')}` : ''}
      </p>
      <ol className="bos-playbook-turns">
        {preview.turns.map(turn => <li key={turn.step} data-turn={turn.step}>
          <header>
            <b>{zh ? `第 ${turn.step} 輪` : `Turn ${turn.step}`} · +{turn.afterDays}d</b>
            <span>{turn.stageLabel}</span>
          </header>
          <p><strong>{zh ? '目標' : 'Goal'}:</strong> {turn.goal}</p>
          <p><strong>{zh ? '問題' : 'Question'}:</strong> {turn.question}</p>
          {!!turn.stageVariants.length && <small className="bos-playbook-stage-note" data-stage-variants={turn.stageVariants.length}>
            {zh ? '階段字眼' : 'Stage wording'} · {turn.stageVariants.map(variant => variant.stageLabel).join(' · ')}
          </small>}
          <p><strong>{zh ? '資格問題' : 'Qualification'}:</strong> {turn.qualificationQuestion}</p>
          <p><strong>{zh ? '下一步' : 'Next action'}:</strong> {turn.nextAction}</p>
          <details>
            <summary>{zh ? '跟進草稿預覽' : 'Follow-up draft preview'} · {turn.followupSubject}</summary>
            <pre>{turn.followupBody}</pre>
          </details>
        </li>)}
      </ol>
      <div className="bos-playbook-objection">
        <b>{zh ? '回應預覽' : 'Objection preview'} · {preview.objectionSubject}</b>
        <p>{preview.objectionOpening}</p>
        <p>{preview.objectionQuestion}</p>
        <small>{preview.buyerName} · {preview.signature}</small>
      </div>
    </section>

    {learning && <section className="bos-playbook-learning" aria-label={zh ? '成效學習' : 'Outcome learning'}
      data-playbook-learning data-learning-sample={learning.minimumSample}>
      <h4><History size={16} aria-hidden />{zh ? '成效學習' : 'Outcome learning'}</h4>
      {learning.blockedBySample
        ? <p className="bos-pref-meta">{zh ? '每個階段／步驟／結果原因需要至少 3 個外聯或結果樣本，先顯示建議。'
          : 'Each stage, step or outcome reason needs at least 3 outreach or outcome samples before suggestions appear.'}</p>
        : <ul className="bos-health-list">{learning.recommendations.map((item, index) =>
          <li key={`${item.kind}:${item.key}:${item.direction}:${index}`}
            data-learning-kind={item.kind} data-learning-key={item.key} data-learning-direction={item.direction}>
            <span>{recommendationText(item)}</span>
            <small>{item.sample} {zh ? '個樣本' : 'samples'}</small>
          </li>)}</ul>}
      {learning.versions.some(item => item.touches.some(touch => touch.eligible)) && <details>
        <summary>{zh ? '各版本步驟成效' : 'Step performance by pinned version'}</summary>
        {learning.versions.filter(item => item.touches.some(touch => touch.eligible)).map(item =>
          <p key={item.version === null ? 'builtin' : item.version} data-learning-version={item.version ?? ''}>
            <b>{item.version === null ? (zh ? '內建流程' : 'Built-in') : `v${item.version}`}</b>{' · '}
            {item.touches.filter(touch => touch.eligible).map(touch =>
              `${zh ? '第' : 'T'}${touch.touch}${zh ? '步' : ''}: ${touch.responses}/${touch.outreach} (${touch.replyRate}%)`).join(' · ')}
          </p>)}
      </details>}
      <small className="bos-pref-meta">{zh ? '只作建議，唔會自動改草稿；任何改動仍需擁有人審閱及發佈。'
        : 'Advisory only; suggestions never change this draft. An owner must review and publish any change.'}</small>
    </section>}

    <section className="bos-playbook-history" data-playbook-section="history" aria-label={zh ? 'Playbook 版本紀錄' : 'Playbook version history'}>
      <h4><History size={16} aria-hidden />{zh ? '版本紀錄' : 'Version history'}</h4>
      {history.length ? <ol>{history.slice().reverse().map(item => <li key={item.version} data-version={item.version}>
        <div>
          <strong>v{item.version} · {item.name}</strong>
          <small>{playbookBaseLabels[item.base][lang]} · {item.publishedAt || (zh ? '時間由伺服器設定' : 'timestamp set by server')}{item.publishedBy ? ` · ${item.publishedBy}` : ''}</small>
          {impact && <small className="bos-playbook-impact" data-impact-version={item.version}>{impactSummary(item.version)}</small>}
        </div>
        {activeVersion === item.version ? <span className="bos-playbook-active"><Check size={14} />{zh ? '使用中' : 'Active'}</span>
          : owner && onSavePlaybook && <button type="button" className="g-link" onClick={() => rollback(item)}>
            <RotateCcw size={14} />{zh ? `還原至 v${item.version}` : `Roll back to v${item.version}`}</button>}
      </li>)}</ol> : <p className="bos-pref-meta">{zh ? '未發佈過自訂版本，現時使用內建流程。'
        : 'No published custom version yet; the built-in pack is active.'}</p>}
      {impact?.versions.some(row => row.version === null) && <p className="bos-pref-meta" data-impact-version="builtin">
        {zh ? '內建流程' : 'Built-in playbook'} · {impactSummary(null)}
      </p>}
      {impact && <small className="bos-pref-meta">{zh ? '只顯示關聯，唔代表因果；版本成效可能受買家同市場組合影響。'
        : 'Associations only, not causation; version results may reflect buyer and market mix.'}</small>}
    </section>

    {migrationItems.length > 0 && <section className="bos-playbook-migration" aria-label={zh ? '遷移助手' : 'Migration assistant'}>
      <header>
        <div>
          <h4>{zh ? `遷移助手 · 目標 v${migration?.targetVersion}` : `Migration assistant · target v${migration?.targetVersion}`}</h4>
          <small>{zh ? '只會更改版本綁定；事件、草稿、跟進同批准紀錄保持不變。'
            : 'Changes only the version pin; events, drafts, follow-ups and approvals stay intact.'}</small>
        </div>
        <button type="button" className="g-link" disabled={!canWrite}
          onClick={() => setMigrateSelected(migrationItems.filter(item => item.eligible).map(item => item.dealId))}>
          {zh ? '揀選可遷移商機' : 'Select eligible'}
        </button>
      </header>
      <ul>{migrationItems.map(item => <li key={item.dealId} data-eligible={item.eligible}>
        <label className="bos-playbook-check">
          <input type="checkbox" checked={migrateSelected.includes(item.dealId)}
            disabled={!item.eligible || !canWrite}
            aria-label={(zh ? '揀選遷移 ' : 'Select migration ') + item.name}
            onChange={() => toggleMigration(item.dealId)} />
          <span>{item.name}</span>
        </label>
        <small>{item.currentLabel} → v{item.targetVersion}{item.stageLabel ? ` · ${item.stageLabel}` : ''}</small>
        {item.flags.length > 0 && <div className="bos-playbook-flags">{item.flags.map(flag =>
          <span key={flag} data-flag={flag}>{migrationFlagText(flag)}</span>)}</div>}
      </li>)}</ul>
      <div className="bos-playbook-actions">
        <button type="button" className="g-btn" disabled={!canWrite || !migrateSelected.length || !onMigrateDeals}
          onClick={migrateSelectedNow}>
          {zh ? `遷移已選 ${migrateSelected.length} 個` : `Migrate selected (${migrateSelected.length})`}
        </button>
      </div>
    </section>}

    <section className="bos-playbook-library" aria-label={zh ? 'Playbook 範本庫' : 'Workspace playbook library'}>
      <header>
        <div>
          <h4>{zh ? 'Playbook 範本庫' : 'Workspace playbook library'}</h4>
          <small>{zh ? '儲存可重用範本，套用到品牌或建立新品牌草稿；範本唔會自動發佈。'
            : 'Save reusable templates, load one into a brand or create a new brand draft. Templates never auto-publish.'}</small>
        </div>
        {onImportTemplates && canWrite && <>
          <input ref={importRef} type="file" accept=".json,application/json" style={{ display: 'none' }}
            aria-label={zh ? '匯入 Playbook 範本 JSON' : 'Import playbook templates JSON'}
            onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void importTemplatesFile(file) }} />
          <button type="button" onClick={() => importRef.current?.click()}>
            <FileUp size={15} aria-hidden />{zh ? '匯入範本' : 'Import templates'}
          </button>
        </>}
      </header>
      {templateError && <p role="alert" className="bos-playbook-error">{templateError}</p>}
      {library.length ? <ul>{library.map(template => <li key={template.id} data-template-id={template.id}>
        <div>
          <strong>{template.name}</strong>
          <small>{playbookBaseLabels[template.base][lang]} · {template.summary}</small>
          <small>{template.createdBy} · {template.createdAt}</small>
        </div>
        <div className="bos-playbook-actions">
          <button type="button" disabled={!canWrite} onClick={() => applyTemplate(template)}>
            {zh ? '套用範本' : 'Use template'}
          </button>
          {onCreateBrandFromTemplate && canWrite && <button type="button" onClick={() => onCreateBrandFromTemplate(template)}>
            {zh ? '用範本建立品牌' : 'Create brand from template'}
          </button>}
          <button type="button" onClick={() => downloadPlaybookTemplate(template)}>
            <Download size={15} aria-hidden />{zh ? '匯出' : 'Export'}
          </button>
          {onDeleteTemplate && canWrite && (owner || template.createdBy === actorId) &&
            <button type="button" onClick={() => onDeleteTemplate(template.id)}>
              <Trash2 size={15} aria-hidden />{zh ? '刪除' : 'Delete'}
            </button>}
        </div>
      </li>)}</ul> : <p className="bos-pref-meta">{zh ? '未儲存任何 Playbook 範本。' : 'No saved playbook templates yet.'}</p>}
    </section>

    <footer className="bos-playbook-actions">
      <button type="button" onClick={reset} disabled={!canWrite}>
        <RotateCcw size={15} aria-hidden />{zh ? '重設草稿' : 'Reset draft'}
      </button>
      {onSaveTemplate && canWrite && <button type="button" onClick={saveAsTemplate}>
        {zh ? '儲存為範本' : 'Save as template'}
      </button>}
      {canPropose && <label className="bos-playbook-proposal-note">{zh ? '提案備註' : 'Proposal note'}
        <input value={proposalNote} maxLength={240} aria-label={zh ? '提案備註' : 'Proposal note'}
          onChange={event => setProposalNote(event.target.value)} />
      </label>}
      {canPropose && <button type="button" className="bos-pref-primary" onClick={submitProposal}
        disabled={!canWrite || !onSubmitProposal}>
        {proposal ? (zh ? '更新提案' : 'Update proposal') : (zh ? '儲存提案' : 'Save proposal')}
      </button>}
      {!proposal && <button type="button" className="bos-pref-primary bos-playbook-publish" onClick={publish}
        disabled={!owner || !onSavePlaybook || !canWrite}
        title={!owner ? (zh ? '只有擁有人可以發佈' : 'Only the owner can publish') : undefined}>
        <Send size={15} aria-hidden />{zh ? `發佈 v${nextVersion}` : `Publish v${nextVersion}`}
      </button>}
    </footer>
  </section>
}
