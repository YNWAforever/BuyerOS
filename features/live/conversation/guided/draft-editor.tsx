'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, Bookmark, Building2, Check, ChevronDown, Copy, FileSearch, History, Pencil, RefreshCw, ShieldCheck } from 'lucide-react'
import { draftConfirmed, draftReviewHash, needsReview, reviewDraft } from './draft-model'
import type { Brand, Brief, Buyer, Draft, Lang } from './model'
import type { PilotAdapter, ThreadCollaboration } from '../../../studio-pilot/contracts'
import { newDraft, verifiedTemplate } from './draft-model'
import './draft-editor.css'

type Props = {
  lang: Lang
  draft: Draft
  buyer: Buyer
  brand: Brand
  brief: Brief
  versions: Draft[]
  temporary?: boolean
  pilot?: PilotAdapter
  stale?: boolean
  approved?:Brand
  candidate?:Draft['generated'] & {translationBase?:Draft['translationBase']}
  translationSource?:Draft
  onChange: (draft: Draft) => void
  onSave: (draft: Draft) => void
  onEvidence: () => void
  threadId?: string
  approvalRequired?: boolean
  onReview?: () => void
}

const locale = { zh: 'zh-HK', en: 'en-GB' }

function wordCount(text: string, language: Lang) {
  if (!Intl.Segmenter) return text.match(/\p{Script=Han}|[\p{L}\p{N}]+/gu)?.length ?? 0
  let count = 0
  for (const segment of new Intl.Segmenter(locale[language], { granularity: 'word' }).segment(text)) {
    if (segment.isWordLike) count++
  }
  return count
}

export function DraftEditor({ lang, draft, buyer, brand, brief, versions, temporary = false, onChange, onSave, onEvidence, pilot, stale, approved, candidate, translationSource, threadId, approvalRequired = false, onReview }: Props) {
  const t = (zh: string, en: string) => lang === 'zh' ? zh : en
  const id = useId()
  const subject = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState<'saved' | 'copied' | 'failed' | 'reviewed' | 'confirmed' | 'approval' | null>(null)
  const [approval, setApproval] = useState<ThreadCollaboration>()
  useEffect(()=>{
    setApproval(undefined)
    if(!approvalRequired||!pilot?.collaboration||!threadId||pilot.status!=='saved')return
    let active=true
    const timer=window.setTimeout(()=>{
      void pilot.collaboration.get(threadId).then(next=>{if(active)setApproval(next)}).catch(()=>{})
    },250)
    return ()=>{active=false;clearTimeout(timer)}
  },[approvalRequired,threadId,pilot?.status,draft.id,draft.version,draft.subject,draft.body])
  const messages = {
    saved: t('已儲存草稿。', 'Draft saved.'),
    copied: t('已複製主旨同內文。', 'Subject and message copied.'),
    failed: t('複製唔到，請選取文字手動複製。', 'Couldn’t copy. Select the text and copy it manually.'),
    reviewed: t('已更新草稿。', 'Draft updated.'),
    confirmed: approvalRequired
      ? t('已確認草稿，但仍需團隊批准先可以複製。', 'Draft confirmed. Team approval is still required before copying.')
      : t('已確認草稿，可以複製。', 'Draft confirmed. Ready to copy.'),
    approval: t('未獲批准，未能複製。請先批准目前草稿版本。', 'Not approved. Approve this exact draft version before copying.'),
  }
  const inScope = (item: Draft) => item.buyerId === buyer.id && item.brandId === brand.id
  if (!inScope(draft)) {
    return <p className="bo-gdraft" role="alert">{t('請揀返呢個品牌同買家嘅草稿。', 'Choose a draft for this brand and buyer.')}</p>
  }

  const history = versions.filter(inScope)
  const suggested=candidate&&draft.generated&&(candidate.subject!==draft.generated.subject||candidate.body!==draft.generated.body)
    ?{subject:candidate.subject,body:candidate.body}:undefined
  const review = needsReview(draft, brand, brief)||suggested ? reviewDraft(draft, buyer, brand, brief,suggested,translationSource) : null
  const languageName = (value: Lang) => value === 'zh' ? t('廣東話', 'Cantonese') : t('英文', 'English')
  const differences = review ? [
    [t('品牌', 'Brand'), draft.brandName, brand.name],
    [t('產品', 'Product'), draft.brief.product, review.proposed.brief.product],
    [t('語言', 'Language'), languageName(draft.brief.language), languageName(brief.language)],
    [t('篇幅','Length'),draft.brief.concise?t('精簡','Short'):t('一般','Standard'),brief.concise?t('精簡','Short'):t('一般','Standard')],
  ].filter(([, before, after]) => before !== after) : []
  const complete = Boolean(draft.subject.trim() && draft.body.trim())
  const count = wordCount(draft.body, draft.brief.language)
  const restricted=!!pilot&&(!!stale||!pilot.canWrite)
  const templateVerified=!!pilot&&verifiedTemplate(draft,buyer,approved)
  const confirmed=!!pilot&&draftConfirmed(draft,brand,buyer)
  const approvalOk=!approvalRequired||Boolean(pilot?.status==='saved'&&approval?.approvalValid&&
    approval.subjectKind==='draft'&&approval.subjectId===draft.id&&approval.subjectVersion===draft.version)
  const approvedCurrent=approvalRequired&&approvalOk
  const needsConfirmation=!!pilot&&!templateVerified&&!confirmed&&!approvedCurrent
  const guardrails=pilot?.status==='saved'&&approval?.threadId===threadId&&approval?.subjectKind==='draft'&&approval.subjectId===draft.id&&approval.subjectVersion===draft.version
    ?approval.guardrails:undefined
  const guardrailIssues=guardrails?.issues??[]
  const guardrailOk=!guardrailIssues.length||guardrails?.acknowledged===true
  const guardrailMessage=(issue:{code:string;message:string;term?:string|null})=>{
    const term=issue.term?` · ${issue.term}`:''
    if(issue.code==='banned_phrase')return t('禁用字眼','Banned phrase')+term
    if(issue.code==='unconfirmed_claim')return t('未獲確認聲明','Unconfirmed claim')+term
    if(issue.code==='numeric_conflict')return t('數值差異','Numeric conflict')+' · '+issue.message.replace(/^Numeric conflict:\s*/,'')
    if(issue.code==='expired_source')return t('來源已過期','Expired source')+' · '+issue.message
    if(issue.code==='source_missing')return t('所選來源已移除','Selected source missing')
    return t('引用來源已更新','Cited source changed')
  }
  const copyBlocked = !complete || !!review || restricted || (needsConfirmation&&!review) || !approvalOk || !guardrailOk
  const edit = (patch: Partial<Pick<Draft, 'subject' | 'body'>>) => {
    setNotice(null)
    if(approvalRequired)setApproval(undefined)
    // Keep the source for comparison. Only unchanged passages can reuse its wording.
    onChange({ ...draft, ...patch,...(pilot?{needsReview:true,confirmedHash:undefined}:{translationOf:undefined}) })
  }
  function confirmDraft() {
    if (!complete || restricted) return
    onChange({ ...draft, confirmedHash: draftReviewHash(draft, brand, buyer) })
    setNotice('confirmed')
  }
  function useTemplate() {
    const original = newDraft(brand, buyer, brief, draft.kind)
    if (window.confirm(t('要將目前草稿改成品牌範本？','Replace this draft with the brand template?'))) {
      onChange({ ...original, buyerVersion: draft.buyerVersion, sourceVersion: draft.sourceVersion })
      setNotice(null)
    }
  }
  async function copy() {
    if (copyBlocked) return
    try {
      if(pilot&&!await pilot.checkAccess()){setNotice('failed');return}
      if(approvalRequired){
        if(!pilot||!threadId||!approval){setNotice('approval');return}
        const current=await pilot.collaboration.handoff(threadId,approval).catch(()=>undefined)
        if(!current||current.id!==draft.id||current.version!==draft.version||
            current.subject!==draft.subject||current.body!==draft.body){
          setApproval(undefined);setNotice('approval');return
        }
        await navigator.clipboard.writeText(`${current.subject}\n\n${current.body}`)
      }else{
        await navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`)
      }
      setNotice('copied')
    } catch {
      setNotice('failed')
    }
  }

  return (
    <section className="bo-gdraft" lang={locale[lang]} aria-label={t('電郵草稿', 'Email draft')}>
      <div className="bo-gdraft-row">
        <Building2 size={18} aria-hidden />
        <strong className="bo-gdraft-buyer">{buyer.name}</strong>
        <button type="button" className="bo-gdraft-link" onClick={onEvidence}>
          <FileSearch size={16} aria-hidden />{t('睇依據', 'View evidence')}
        </button>
      </div>

      {review && (
        <div className="bo-gdraft-review" id={id + '-review'}>
          <strong className="bo-gdraft-row"><RefreshCw size={15} aria-hidden />
            {t('要求改咗，核對後先可以複製', 'Review changes before copying')}
          </strong>
          {differences.map(([label, before, after]) => (
            <div key={label} className="bo-gdraft-diff">
              <span>{label}</span><del>{before || '—'}</del>
              <ArrowRight size={14} aria-label={t('改為', 'to')} /><b>{after || '—'}</b>
            </div>
          ))}
          {review.changes.length > 0 && (
            <details>
              <summary>{t('睇建議修改', 'Preview edits')} ({review.changes.length})<ChevronDown size={15} aria-hidden /></summary>
              {review.changes.map(({ field, before, after }, index) => (
                <div key={index} className="bo-gdraft-edit">
                  <span>{field === 'subject' ? t('主旨', 'Subject') : t('內文', 'Message')}</span>
                  <del>{before}</del><ins>{after}</ins>
                </div>
              ))}
            </details>
          )}
          {review.untranslated ? <span role="alert">{t(
            '部分手動修改未能翻譯，原稿已保留。請用 MiMo 翻譯簡短純文字，避免加入聯絡資料、連結、數字或商業承諾。',
            'Some manual edits could not be translated. Your draft is intact. Use live translation with short plain text, without contact details, links, numbers or commercial terms.'
          )}</span> : review.unresolved && <span>{t('自訂內容仲未符合新要求，請先改好舊資料或語言。', 'Update the old wording or language in your custom text first.')}</span>}
          <div className="bo-gdraft-row">
            <button type="button" className="bo-gdraft-primary" disabled={restricted || !complete || review.unresolved}
              onClick={() => {
                const applied: Draft = pilot
                  ? {...review.proposed, id:crypto.randomUUID(), version:0,
                      translationBase:review.proposed.translationOf?candidate?.translationBase:undefined, confirmedHash:undefined}
                  : review.proposed
                onChange(pilot?{...applied, confirmedHash:draftReviewHash(applied, brand, buyer)}:applied)
                setNotice(pilot ? 'confirmed' : 'reviewed')
                subject.current?.focus()
              }}>
              <Check size={15} aria-hidden />
              {review.changes.length ? t('套用建議', 'Apply edits') : t('確認已核對', 'Confirm review')}
            </button>
            <button type="button" className="bo-gdraft-link" onClick={() => subject.current?.focus()}>
              <Pencil size={14} aria-hidden />{t('自己改', 'Edit manually')}
            </button>
          </div>
        </div>
      )}

      {needsConfirmation && !review && (
        <div className="bo-gdraft-review" id={id + '-confirm'} data-draft-confirmation>
          <strong className="bo-gdraft-row"><ShieldCheck size={15} aria-hidden />
            {t('複製前請核對草稿', 'Review this draft before copying')}
          </strong>
          <p className="bo-gdraft-summary">
            {t(`收件人：${buyer.name} · ${brand.name} · ${draft.brief.product || '未指定產品'}`,
              `Recipient: ${buyer.name} · ${brand.name} · ${draft.brief.product || 'no product'}`)}
          </p>
          <small>{t('確認會保留目前文字，只係解鎖呢個版本嘅複製。','Confirming keeps your wording and unlocks copying for this exact version.')}</small>
          <div className="bo-gdraft-row">
            <button type="button" className="bo-gdraft-primary" data-confirm-draft
              disabled={restricted || !complete} onClick={confirmDraft}>
              <Check size={15} aria-hidden />{t('確認草稿', 'Confirm draft')}
            </button>
            <button type="button" className="bo-gdraft-link" onClick={() => subject.current?.focus()}>
              <Pencil size={14} aria-hidden />{t('先修改', 'Edit first')}
            </button>
            <button type="button" className="bo-gdraft-link" onClick={useTemplate}>
              {t('改用品牌範本', 'Use brand template')}
            </button>
          </div>
        </div>
      )}

      {guardrails && guardrailIssues.length>0 && <div className="bo-gdraft-guardrails" data-draft-guardrails
        data-issues={guardrailIssues.length} data-acknowledged={guardrails.acknowledged}>
        <strong><ShieldCheck size={15} aria-hidden/>{t('聲明及來源檢查','Claim and source checks')} · {guardrailIssues.length}</strong>
        <ul>{guardrailIssues.map(issue=><li key={issue.id} data-guardrail-code={issue.code}>
          {guardrailMessage(issue)}
        </li>)}</ul>
        {guardrails.acknowledged&&guardrails.acknowledgement
          ?<small>{t('擁有人已確認目前版本：','Owner acknowledged this version: ')}{guardrails.acknowledgement.reason}</small>
          :<small>{guardrails.requiresAcknowledgement
            ?t('請先修正，或由工作區擁有人明確確認此版本，先可以批准。','Correct the draft or ask a workspace owner to acknowledge these issues.')
            :t('請先重新核對買家、草稿同引用來源。','Check the buyer, wording and cited sources before approval.')}</small>}
      </div>}

      {restricted&&<p className="g-draft-warning">{t('依據或權限已改變。只供檢視。','Access or evidence changed. Read only.')}</p>}
      {approvalRequired&&<div className="bo-gdraft-approval" data-approved={approval?.approvalValid===true}>
        <ShieldCheck size={16} aria-hidden/>
        <span>{approvalOk
          ?copyBlocked?t('目前版本已獲批准，但仍需完成草稿或聲明核對。','This version is approved, but draft or claim checks still need attention.')
            :t('已批准目前版本，可以複製。','Current version is approved and ready to copy.')
          :t('共享工作區嘅草稿要批准目前版本先可以複製。','Shared-workspace drafts require approval of this exact version before copying.')}</span>
        {onReview&&<button type="button" className="bo-gdraft-link" onClick={onReview}>{t('開啟審閱','Open review')}</button>}
      </div>}
      <div className="bo-gdraft-fields" onCopy={event => { if (copyBlocked) event.preventDefault() }}
        onCut={event => { if (copyBlocked) event.preventDefault() }}>
        <label htmlFor={id + '-subject'}>{t('主旨', 'Subject')}</label>
        <input id={id + '-subject'} ref={subject} value={draft.subject} lang={locale[draft.brief.language]} maxLength={500} readOnly={restricted}
          onChange={event => edit({ subject: event.target.value })} />
        <div className="bo-gdraft-row">
          <label htmlFor={id + '-body'}>{t('內文', 'Message')}</label>
          <span className="bo-gdraft-count">{t(`${count} 個詞`, `${count} ${count === 1 ? 'word' : 'words'}`)}</span>
        </div>
        <textarea id={id + '-body'} rows={10} value={draft.body} lang={locale[draft.brief.language]} maxLength={8000} readOnly={restricted}
          onChange={event => edit({ body: event.target.value })} />
      </div>
      <div className="bo-gdraft-row">
        {temporary ? (
          <span className="bo-gdraft-temporary">{t('無痕對話 · 不儲存', 'Temporary chat · not saved')}</span>
        ) : (
          <button type="button" className="bo-gdraft-primary" disabled={!complete||restricted}
            onClick={() => { onSave(draft); setNotice('saved') }}>
            <Bookmark size={16} aria-hidden />{t('儲存草稿', 'Save draft')}
          </button>
        )}
        <button type="button" onClick={copy} disabled={copyBlocked}
          aria-describedby={review ? id + '-review' : needsConfirmation ? id + '-confirm' : undefined}>
          <Copy size={16} aria-hidden />{t('複製', 'Copy')}
        </button>
      </div>
      <div className="bo-gdraft-status" role="status">
        {notice==='saved'&&pilot&&pilot.status!=='saved'?t('等待同步…','Waiting for sync…'):notice && !(temporary && notice === 'saved') ? messages[notice]
          : confirmed&&!templateVerified ? messages.confirmed
          : history.some(d=>d.id===draft.id&&d.subject===draft.subject&&d.body===draft.body)?messages.saved
          : !temporary && t('只會儲存草稿，唔會寄出。', 'Saving a draft won’t send an email.')}
      </div>
      <div className="bo-gdraft-history">
        <strong className="bo-gdraft-row"><History size={16} aria-hidden />{t('已儲存版本', 'Saved versions')} ({history.length})</strong>
        {!history.length && <span>{t('暫時未有儲存版本。', 'No saved versions yet.')}</span>}
        {history.map(item => {
          const stale = !!pilot||needsReview(item, brand, brief)
          return (
            <details key={item.id} onCopy={event => { if (stale) event.preventDefault() }}>
              <summary>
                <b>v{item.version}</b>
                <span className="bo-gdraft-title">{item.subject}</span>
                <time dateTime={item.date}>{new Date(item.date).toLocaleString(locale[lang], { dateStyle: 'short', timeStyle: 'short' })}</time>
                <ChevronDown size={15} aria-hidden />
              </summary>
              {stale && <span>{t('要求改咗，呢個版本只供參考。', 'The brief changed. This version is for reference only.')}</span>}
              <div className="bo-gdraft-snapshot" lang={locale[item.brief.language]}>{item.body}</div>
            </details>
          )
        })}
      </div>
    </section>
  )
}
