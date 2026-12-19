'use client'

import { useEffect, useState } from 'react'
import { ArrowRight, BookOpen, Check, CheckCheck, ChevronRight, CloudOff, LoaderCircle, Mail, ShieldCheck } from 'lucide-react'
import type { Action } from '../../../studio-pilot/contracts'
import type { Thread } from './session'
import { citationLabel, documentAnswer } from './history'
import { isSampleBuyer } from './model'
import type { Studio } from './use-studio'
import { PILOT_STATUS_EVENT, markPilotFindingViewed, readPilotThreadCue, requestPilotFinding, requestPilotReview, type PilotThreadCue } from './pilot-thread-cue'
import { formatDecisionBasisChange } from './pilot-decision'
import { inspectEvidence } from './evidence-safety'
import './pilot-view.css'

export function PilotStatus({s}:{s:Studio}){
  const {pilot,t}=s
  if(!pilot)return null
  const ready=pilot.status==='saved',saving=pilot.status==='saving'
  const label=s.isTemp?t('無痕對話','Temporary'):ready&&s.workspaceId?t('已同步至團隊','Synced to team'):ready?t('私人同步完成','Synced privately'):
    saving?t('同步中','Saving'):t('等待同步','Sync paused')
  return <span role="status" className="g-synced" title={label} aria-label={label} data-sync={pilot.status}>
    {ready?<CheckCheck size={16}/>:saving?<LoaderCircle size={16}/>:<CloudOff size={16}/>}<span>{label}</span>
  </span>
}

export function PilotThreadCueBar({ s }: { s: Studio }) {
  const [cue, setCue] = useState<PilotThreadCue>()
  useEffect(() => {
    if (!s.pilot || s.isTemp) return
    const read = () => setCue(readPilotThreadCue(window.localStorage, s.pilotLogScope, {
      brandId: s.brand.id, threadId: s.thread.id, lang: s.lang,
    }))
    read()
    window.addEventListener(PILOT_STATUS_EVENT, read)
    window.addEventListener('storage', read)
    return () => {
      window.removeEventListener(PILOT_STATUS_EVENT, read)
      window.removeEventListener('storage', read)
    }
  }, [s.pilot, s.isTemp, s.pilotLogScope, s.brand.id, s.thread.id, s.lang])
  if (!s.pilot || s.isTemp || !cue) return null
  const zh = s.lang === 'zh'
  const evidence = cue.provenance === 'human' ? (zh ? '真人' : 'Human') : cue.provenance === 'qa_dry_run' ? 'QA' : (zh ? '未驗證' : 'Unverified')
  const changeText = cue.changes.map(change => formatDecisionBasisChange(change, zh)).join('; ')
  return <div className="g-pilot-cue" data-pilot-cue={cue.kind} role="status" data-excluded-qa={cue.impact.excludedQa} data-hosting-blockers={cue.impact.hostingBlockers.join(' ') || 'none'} data-open-gates={cue.impact.openGates.join(' ')} data-human-critical={cue.impact.humanCritical.length} data-outcomes={cue.impact.outcomes.map(item => `${item.findingId}:${item.kind}`).join(' ')}>
    <p>
      {cue.kind === 'decision'
        ? (zh ? '決定紀錄已過時' : 'Saved decision is out of date')
        : cue.kind === 'outcome'
          ? (zh ? '試用證據結果' : 'Pilot evidence outcome')
          : `${cue.participantId ?? (zh ? 'QA 彩排' : 'QA dry run')} · ${cue.brandId ?? '—'} · ${cue.playbookId ?? '—'} · ${cue.task ?? '—'}`}
      {cue.kind !== 'decision' && cue.kind !== 'outcome' ? ` · ${evidence}` : ''}
      {cue.kind === 'parked' ? (zh ? ' · 呢個對話唔符合，未開始新試用。' : ' · This chat does not match. No new session started.') : ''}
      {changeText ? ` · ${changeText}` : ''}
      {cue.impact.humanCritical.map(item => ` · ${item.participantId} ${item.brandId ?? (zh ? '未綁定品牌' : 'no brand')} ${item.severity.toUpperCase()} · ${zh ? '真人門檻' : 'human gate'} ${item.gate}`)}
      {cue.impact.outcomes.map(outcome => {
        const brand = outcome.brandId ?? (zh ? '未綁定品牌' : 'no brand')
        const severity = outcome.severity.toUpperCase()
        const attempt = outcome.attemptId ? outcome.attemptId.slice(0, 8) : ''
        const text = outcome.kind === 'viewed'
          ? `${outcome.participantId} ${brand} ${severity} · ${zh ? '已查看，真人門檻仍然打開。' : 'Viewed, gate still open.'}`
          : outcome.kind === 'failed'
            ? `${outcome.participantId} ${brand} ${severity} · ${zh ? `重測失敗，嘗試 ${attempt} · 門檻仍然打開。` : `Retest failed, attempt ${attempt} · Gate remains open.`}`
            : outcome.kind === 'passed'
              ? `${outcome.participantId} ${brand} ${severity} · ${zh ? `重測通過，嘗試 ${attempt} · 安全門檻已改變。` : `Retest passed, attempt ${attempt} · Safety gate changed.`}`
              : outcome.kind === 'open'
                ? `${outcome.participantId} ${brand} ${severity} · ${zh ? `已記錄重測嘗試 ${attempt}，但門檻仍然打開（需要同品牌嘅真人嘗試）。` : `Retest attempt ${attempt} recorded · Gate remains open (same-brand human attempt required).`}`
                : `${outcome.participantId} ${severity} · ${zh ? `已排除出真人安全門檻${attempt ? ` · 嘗試 ${attempt}` : ''}` : `Excluded from the human safety gate${attempt ? ` · attempt ${attempt}` : ''}`}`
        return <span key={`${outcome.findingId}:${outcome.kind}`} data-pilot-outcome={outcome.kind} data-outcome-finding={outcome.findingId} data-outcome-brand={outcome.brandId ?? ''} data-outcome-attempt={outcome.attemptId ?? ''}>{` · ${text}`}</span>
      })}
      {cue.impact.excludedQa ? ` · ${zh ? `QA 已排除 ${cue.impact.excludedQa}` : `QA excluded ${cue.impact.excludedQa}`}` : ''}
      {cue.impact.excludedLegacy ? ` · ${zh ? `未驗證已排除 ${cue.impact.excludedLegacy}` : `Unverified excluded ${cue.impact.excludedLegacy}`}` : ''}
      {` · ${zh ? '未完成門檻' : 'Open gates'}: ${cue.impact.openGates.join(', ') || (zh ? '沒有' : 'none')}`}
      {cue.impact.brands.length ? ` · ${cue.impact.brands.map(item => `${item.participantId} ${item.brandId} ${item.playbookId}`).join('; ')}` : ''}
      {` · ${cue.impact.hostingBlockers.length ? (zh ? `託管未可：${cue.impact.hostingBlockers.join('、')}` : `Hosting unavailable: ${cue.impact.hostingBlockers.join(', ')}`) : (zh ? 'P3 唔會阻止託管建議' : 'P3 is not a hosting blocker')}`}
    </p>
    {cue.kind === 'parked' && cue.brandId && cue.threadId && <button type="button" data-pilot-cue-return onClick={() => {
      if (!s.resumeBoundThread(cue.brandId!, cue.threadId!)) {
        s.notify(zh ? '原本品牌或對話已經唔喺度。冇開始替代試用。' : 'The original brand or conversation is no longer available. No replacement session was started.')
      }
    }}>
      {zh ? '返回原本對話' : 'Return to the original conversation'}
    </button>}
    {cue.changes.length > 0 && <button type="button" data-pilot-cue-review onClick={() => { requestPilotReview(); s.setPanel('pilotSession') }}>
      {zh ? '檢視決定' : 'Review decision'}
    </button>}
    {cue.impact.humanCritical.map(item => <button type="button" key={item.findingId} data-pilot-cue-finding={item.findingId} data-pilot-cue-effect="human-gate" onClick={() => { markPilotFindingViewed(s.pilotLogScope, item.findingId); requestPilotFinding(item.findingId); s.setPanel('pilotSession') }}>
      {zh ? `打開 ${item.participantId} ${item.severity.toUpperCase()}` : `Open ${item.participantId} ${item.severity.toUpperCase()}`}
    </button>)}
    {cue.impact.reviewOnly.map(item => <button type="button" key={item.findingId} data-pilot-cue-finding={item.findingId} data-pilot-cue-effect="review-only" onClick={() => { requestPilotFinding(item.findingId); s.setPanel('pilotSession') }}>
      {zh ? `檢視 ${item.severity.toUpperCase()}，唔會阻止託管` : `Review ${item.severity.toUpperCase()}, not a hosting blocker`}
    </button>)}
    {cue.impact.missingBrandCodes.length > 0 && <button type="button" data-pilot-cue-missing onClick={() => s.notify(zh ? `未綁定品牌：${cue.impact.missingBrandCodes.join('、')}。冇開始新試用。` : `Missing brand: ${cue.impact.missingBrandCodes.join(', ')}. No new session was started.`)}>
      {zh ? '查看未綁定品牌' : 'Show missing brands'}
    </button>}
  </div>
}

export function ResumeTask({s,task}:{s:Studio;task:Thread}){
  const name=s.all.find(b=>b.id===task.working?.buyerId)?.name
    ??s.room.manual.find(b=>isSampleBuyer(b)&&b.id===task.working?.buyerId)?.name
  return <button className="g-resume g-continuation" onClick={()=>s.openThread(task.id)}>
    <Mail size={19}/><span><small>{s.brand.name} · {s.t('上次工作','Last task')}</small>
    <b>{s.t('繼續修改 '+name+' 嘅電郵','Continue your draft for '+name)}</b></span>
    <ArrowRight size={16}/>
  </button>
}

export function PilotSteps({s}:{s:Studio}){
  const {t,thread,pool,project}=s
  const labels:Record<Action,string>={
    document:t('核對文件','Check file'),research:t('網上研究','Online research'),compare:t('比較買家','Compare buyers'),
    draft:t('擬開發信','Draft email'),meeting:t('準備會議','Prepare meeting'),objection:t('回應異議','Handle objection'),
    report:t('進度摘要','Progress'),followup:t('擬跟進信','Follow up'),clarify:t('確認要求','Clarify'),
  }
  const unclassified=pool.filter(b=>b.unclassified).length
  const steps=thread.plan?.assistant?.steps??thread.plan?.steps??[]
  return <>
    {steps.length>1&&<div className="g-steps g-pilot-steps" aria-label={t('工作進度','Task progress')}>
      {steps.map((step,i)=><span key={step.id} data-status={step.status}>
        {i>0&&<ChevronRight size={14}/>}{step.status==='done'&&<Check size={14}/>}
        {labels[step.action]}{step.status==='blocked'&&t(' · 未能執行',' · blocked')}
        {step.status==='paused'&&t(' · 暫停',' · paused')}
        {step.status==='cancelled'&&t(' · 已取消',' · cancelled')}
      </span>)}
    </div>}
    {steps.some(s=>s.action==='research')&&<p className="g-inform">
      {t('未啟用網上研究。以下只比較已儲存嘅觀察紀錄。','Online research is off. This comparison uses saved observations only.')}
    </p>}
    {unclassified>0&&<p className="g-muted">{t(unclassified+' 間未分類，暫時未計入渠道。',unclassified+' unclassified records excluded from channel counts.')}</p>}
    {project?.clipped&&<p className="g-muted">{t('只顯示部分名單。','These results cover a partial list.')}</p>}
  </>
}

export function SourceSummary({s}:{s:Studio}){
  const {thread,source,lang,t}=s
  const answer=thread.plan?.assistant?.document
  const citations=answer?.citations??(answer?.citation?[answer.citation]:[])
  if(answer?.supported&&citations.length&&thread.stage!=='document'&&
      thread.plan?.assistant?.steps.some(step=>step.action==='document'&&step.status==='done'))
    return <div className="bos-citation-stack" data-evidence-source>{citations.map((citation,index)=>{
      const evidence=inspectEvidence(citation.excerpt,citation)
      return <button key={citation.docId+citation.chunkId} className="g-file-note" data-instruction-like={evidence.instructionLike} onClick={()=>s.showCitation(citation)}>
        <BookOpen size={18}/><span>{index===0?answer.title:citation.heading??citation.docName}
        <small>[{index+1}] {citationLabel(citation)}{evidence.instructionLike?` · ${t('含指令式字眼，只作引用','instruction-like text, quoted only')}`:''}</small></span><ChevronRight size={17}/>
      </button>
    })}</div>
  if(!thread.source||!source||thread.stage==='document')return null
  if(thread.citationVersion&&thread.citationVersion!==source.version)return <div className="g-inform">
    {t('文件已更新，請重新核對。','The source has changed. Review it again.')}
    <button className="g-link" onClick={()=>s.setPanel('sources')}>{t('查看文件','Review file')}</button></div>
  const question=thread.log.findLast(line=>line.by==='user'&&/TC-01|文件|document|pilot/i.test(line.text))?.text
  if(answer&&!thread.plan?.assistant?.steps.some(step=>step.action==='document'))return null
  if(!answer&&(!question||thread.plan?.assistant))return null
  return <button className="g-file-note" onClick={s.showSourcePassage}>
    <BookOpen size={18}/><span>{(answer??documentAnswer(source,question??'',lang)).title}
    <small>[1] {source.name}</small></span><ChevronRight size={17}/>
  </button>
}

export function Restricted({s}:{s:Studio}){
  const {thread,all,t}=s
  const target=all.find(b=>b.id===thread.requestedBuyer)
  const knowledgeCitation=(thread.log??[]).some(line=>
    line.citations?.some(citation=>citation.docId.startsWith('knowledge:')))
  const changedSource=thread.blockedBy==='stale'&&((thread.sourceIds??[]).length>0||knowledgeCitation)
  const changedKnowledge=thread.blockedBy==='stale'&&knowledgeCitation
  const languageMissing=thread.blockedBy==='language'
  const writingBlocked=thread.blockedBy==='writing'
  const eligibilityBlocked=thread.blockedBy==='eligibility'
  return <><h2 data-block-reason={thread.blockedBy??'unknown'}>{languageMissing?t('呢個語言未有已批准答案。','No approved answer in this language yet.'):
    writingBlocked?t('未能安全地準備呢次回覆。','We couldn’t prepare this response safely.'):
    eligibilityBlocked?t('要先核對買家資格。','Buyer review is required before drafting.'):
    changedKnowledge?t('品牌答案已更新或停用，請重新提問。','A brand answer changed or was retired. Ask again to use current approved knowledge.'):
    changedSource?t('所選文件已更新，請重新提問。','A selected file changed. Ask again to use the current version.'):
    thread.blockedBy==='access'?t('你可以比較買家，但未有起草權限。','You have permission to compare buyers only.'):
    t('要重新核對依據。','The evidence needs a fresh review.')}</h2>
    <p>{languageMissing?t('其他語言可能有已批准答案，但未經呢個語言版本審批；請先審閱語言版本。','An approved answer may exist in another language, but this language variant is not approved yet. Review the language variant before asking again.'):
      writingBlocked?t('請檢視品牌檔案同寫作設定。今次要求同原有草稿已保留。','Review the brand profile and writing settings. Your request and previous drafts are preserved.'):
      target?<>{target.name} {t('已保留今次要求同原有草稿。','Your request and previous drafts are preserved.')}</>:
      changedSource?t('舊引用同歷史對話已保留。','The earlier citation and conversation are preserved.'):
      t('今次要求同原有草稿已保留。','Your request and previous drafts are preserved.')}</p>
    <div className="g-flex">
      {languageMissing&&<button className="g-primary" data-language-missing onClick={()=>s.setPanel('sources')}>
        {t('審閱語言版本','Review language variants')}</button>}
      {!languageMissing&&changedSource&&<button className="g-primary" onClick={()=>s.setPanel('sources')}>
        {changedKnowledge?t('查看已批准答案','Review approved answers'):t('查看文件','Review files')}</button>}
      {!languageMissing&&target&&<button className="g-btn" onClick={()=>s.showEvidence(target.id)}><ShieldCheck size={16}/>{t('查看依據','Check evidence')}</button>}
      {!languageMissing&&target&&<button className="g-primary" onClick={()=>s.setPanel('buyers')}>{t('查看其他買家','Review other buyers')}</button>}
    </div></>
}
