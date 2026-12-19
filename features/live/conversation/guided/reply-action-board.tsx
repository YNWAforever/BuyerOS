'use client'

import { useState } from 'react'
import { Check, Pencil, ShieldAlert } from 'lucide-react'
import type { Buyer } from './model'
import type { Studio } from './use-studio'
import { asResolved, resolvePlaybook, scopedDeals, stagesFor, stageLabelFor, type Opportunity, type Stage } from './opportunities'
import type { ReplyReview } from './buyer-reply'
import { topics as noteTopics, findNote } from './relationship'
import { useActionConfirmation } from './action-confirmation'
import {
  applyReplyMemoryProposal, buildReplyCreateProposals, buildReplyEvidence, buildReplyMemoryProposals,
  createReplyOpportunity, markReplyLoopDecision, markReplyLoopLink, replyLoopDecisions, replyLoopLinks,
  markReplyLoopValue, replyLoopValues,
  type ReplyCreateProposal, type ReplyMemoryProposal,
} from './reply-action'
import './reply-action.css'
import { groundedProofCheck } from './proof-check'

function MemoryRow({s,buyer,reply,proposal}:{s:Studio;buyer:Buyer;reply:ReplyReview;proposal:ReplyMemoryProposal}){
  const {lang}=s
  const zh=lang==='zh'
  const decision=replyLoopDecisions(s.thread.changes).get(proposal.id)
  const confirmedValue=replyLoopValues(s.thread.changes).get(proposal.id)
  const note=findNote(s.room,buyer)
  const [value,setValue]=useState(proposal.original)
  const confirmation=useActionConfirmation()
  if(decision){
    const saved=confirmedValue??(proposal.field==='timing'?note?.timing:note?.detail?.split(/\r?\n/).at(-1))
    const status=decision==='skipped'?'skipped':decision==='edited'?'edited':'accepted'
    return <li className="rl-proposal" data-memory-proposal={proposal.id} data-memory-key={proposal.signal} data-memory-status={status}>
      <div className="rl-proposal-head">
        <b>{zh?'買家記憶':'Buyer memory'}</b>
        <span className="rl-status" data-memory-receipt>{decision==='skipped'?(zh?'已略過':'Skipped')
          :decision==='edited'?(zh?'已接受並修改':'Accepted with edits'):(zh?'已接受':'Accepted')}</span>
      </div>
      {decision!=='skipped'&&<p className="rl-result">{saved||proposal.original}</p>}
    </li>
  }
  if(proposal.alreadyPresent){
    return <li className="rl-proposal" data-memory-proposal={proposal.id} data-memory-key={proposal.signal} data-memory-status="already">
      <div className="rl-proposal-head"><b>{zh?'買家記憶':'Buyer memory'}</b><span className="rl-status">{zh?'已記錄':'Already remembered'}</span></div>
      <p className="rl-result">{proposal.original}</p>
    </li>
  }
  const preview=proposal.field==='detail'?[proposal.before,value.trim()].filter(Boolean).join('\n'):value.trim()
  function currentProposal(){
    return buildReplyMemoryProposals(s.room,buyer,reply,lang).find(item=>item.id===proposal.id)
  }
  function confirmMemory(){
    return confirmation.perform(()=>{
      const nextRoom=applyReplyMemoryProposal(s.room,buyer,proposal,value.trim(),lang)
      const nextChanges=markReplyLoopDecision(markReplyLoopValue(s.thread.changes,proposal.id,value.trim()),
        proposal.id,value.trim()===proposal.original?'accepted':'edited')
      s.update({...s.thread,changes:nextChanges},nextRoom)
      return zh?'已接受買家記憶建議。':'Buyer memory suggestion accepted.'
    },()=>{
      const fresh=currentProposal()
      return Boolean(fresh&&!fresh.alreadyPresent&&fresh.before===proposal.before&&fresh.original===proposal.original)
    })
  }
  function skipMemory(){
    return confirmation.perform(()=>{
      s.update({...s.thread,changes:markReplyLoopDecision(s.thread.changes,proposal.id,'skipped')})
      return zh?'已略過買家記憶建議。':'Buyer memory suggestion skipped.'
    },()=>Boolean(currentProposal()))
  }
  const acceptLabel=proposal.primary?(zh?'記住細包裝偏好':'Remember smaller packs'):(zh?'接受記憶':'Accept memory')
  return <li className="rl-proposal" data-memory-proposal={proposal.id} data-memory-key={proposal.signal} data-memory-status="proposed">
    <div className="rl-proposal-head">
      <b>{zh?'買家記憶':'Buyer memory'}{proposal.topic?` · ${noteTopics[proposal.topic][lang]}`:''}</b>
      {proposal.quote&&<q>{proposal.quote}</q>}
    </div>
    <label className="rl-field">{zh?'建議內容（可修改）':'Proposed memory (editable)'}
      <input value={value} maxLength={200} data-memory-value onChange={event=>{setValue(event.target.value);confirmation.clear()}}/>
    </label>
    <small className="rl-preview" data-memory-preview>
      {proposal.before?`${zh?'現有':'Existing'}: ${proposal.before} → ${zh?'確認後':'After confirm'}: ${preview}`:
        `${zh?'新記憶':'New memory'}: ${preview}`}
    </small>
    <div className="rl-actions">
      <button type="button" className="g-btn" data-memory-accept disabled={confirmation.busy||!value.trim()} onClick={confirmMemory}>
        <Pencil size={14} aria-hidden />{acceptLabel}
      </button>
      <button type="button" className="g-link" data-memory-skip disabled={confirmation.busy} onClick={skipMemory}>
        {zh?'略過':'Skip'}
      </button>
    </div>
    {confirmation.error&&<p role="alert" className="rl-error" data-memory-error={confirmation.error}>{confirmation.error==='stale'
      ?(zh?'買家記憶已更新，請重新核對。':'Buyer memory changed. Review the updated suggestion.')
      :(zh?'未能儲存記憶，請檢查內容。':'Could not save memory. Check the text.')}</p>}
  </li>
}

function CreateRow({s,buyer,reply,proposal}:{s:Studio;buyer:Buyer;reply:ReplyReview;proposal:ReplyCreateProposal}){
  const {lang}=s
  const zh=lang==='zh'
  const playbook=resolvePlaybook(s.room)
  const [name,setName]=useState(proposal.name)
  const [stage,setStage]=useState<Stage>(proposal.stage)
  const [note,setNote]=useState(proposal.note)
  const [action,setAction]=useState(proposal.action)
  const confirmation=useActionConfirmation()
  function confirmCreate(){
    return confirmation.perform(()=>{
      const edited={...proposal,name:name.trim(),stage,note:note.trim(),action:action.trim()}
      const {room:nextRoom,opportunity}=createReplyOpportunity(s.room,buyer,edited,new Date())
      const nextChanges=markReplyLoopLink(s.thread.changes,reply.sourceId,proposal.lane,opportunity.id)
      s.update({...s.thread,changes:nextChanges},nextRoom)
      return zh?`已建立商機：${opportunity.name}（未寄出任何電郵）`:`Opportunity created: ${opportunity.name}. No email sent.`
    },()=>buildReplyCreateProposals(s.room,buyer,reply,lang,s.thread.changes).some(item=>item.id===proposal.id))
  }
  return <li className="rl-proposal" data-create-opportunity={proposal.id} data-create-lane={proposal.lane} data-create-name={name}>
    <div className="rl-proposal-head">
      <b>{zh?`新商機建議 · ${proposal.lane==='pack'?'包裝':proposal.lane==='product'?'產品':'服務'}`:`New opportunity · ${proposal.lane}`}</b>
      {proposal.quote&&<q>{proposal.quote}</q>}
    </div>
    <label className="rl-field">{zh?'商機名稱':'Opportunity name'}
      <input value={name} maxLength={100} data-new-opportunity-name onChange={event=>{setName(event.target.value);confirmation.clear()}}/>
    </label>
    <div className="rl-two">
      <label className="rl-field">{zh?'建議階段':'Suggested stage'}
        <select value={stage} data-new-opportunity-stage onChange={event=>{setStage(event.target.value as Stage);confirmation.clear()}}>
          {stagesFor(playbook).filter(key=>!['won','lost'].includes(key)).map(key=>
            <option key={key} value={key}>{stageLabelFor(key,lang,playbook)}</option>)}
        </select>
      </label>
      <label className="rl-field">{zh?'下一步':'Next action'}
        <input value={action} maxLength={240} data-new-opportunity-action onChange={event=>{setAction(event.target.value);confirmation.clear()}}/>
      </label>
    </div>
    <label className="rl-field">{zh?'商機備註（可修改）':'Opportunity note (editable)'}
      <textarea rows={2} maxLength={2000} value={note} data-new-opportunity-note onChange={event=>{setNote(event.target.value);confirmation.clear()}}/>
    </label>
    <small className="rl-preview">{zh?'確認後才會新增呢個商機；原有商機、草稿同買家記憶不變。':'Created only after confirmation. Existing opportunities, drafts and buyer memory stay unchanged.'}</small>
    <div className="rl-actions">
      <button type="button" className="g-btn" data-create-opportunity-confirm
        disabled={confirmation.busy||!name.trim()||!note.trim()} onClick={confirmCreate}>
        <Check size={14} aria-hidden />{zh?'確認建立商機':'Create opportunity'}
      </button>
    </div>
    {confirmation.error&&<p role="alert" className="rl-error" data-create-error={confirmation.error}>{zh
      ?(confirmation.error==='stale'?'商機資料已更新，請重新核對。':'未能建立商機，請檢查名稱同內容。')
      :(confirmation.error==='stale'?'Opportunity data changed. Review the suggestion again.':'Could not create the opportunity. Check the name and details.')}</p>}
  </li>
}

export function ReplyActionBoard({s,buyer,reply,chosen,onPrepare}:{
  s:Studio;buyer:Buyer;reply:ReplyReview;chosen:Opportunity[];onPrepare:()=>void
}){
  const {lang}=s
  const zh=lang==='zh'
  if(!s.canWrite||s.isTemp||!s.room.enabled||reply.hold||reply.unresolved||reply.approval?.outbound)return null
  const raw=s.thread.log.findLast((line,index,log)=>line.by==='user'&&!log[index+1]?.buyerBrief)?.text??''
  const evidence=buildReplyEvidence(reply,raw,lang,asResolved(resolvePlaybook(s.room)).base)
  const memories=buildReplyMemoryProposals(s.room,buyer,reply,lang)
  const creates=buildReplyCreateProposals(s.room,buyer,reply,lang,s.thread.changes)
  const proof=groundedProofCheck(s.room,raw,lang)
  const missingProof=proof.filter(item=>item.missing).length
  const storedLinks=replyLoopLinks(s.thread.changes,reply.sourceId)
  const linked=(Object.entries(storedLinks) as [keyof typeof storedLinks,string][])
    .map(([lane,id])=>({lane,deal:scopedDeals(s.room,buyer).find(item=>item.id===id)}))
    .filter((entry):entry is {lane:keyof typeof storedLinks;deal:NonNullable<typeof entry.deal>}=>Boolean(entry.deal))
  return <section className="rl-board" data-reply-action-board={reply.sourceId} data-reply-evidence-map
    aria-label={zh?'回覆到行動審核':'Reply-to-action review'}>
    <header className="rl-head">
      <div><span className="rl-kicker">{s.room.brand.name} · {zh?'回覆到行動':'Reply to action'}</span>
        <h3>{[buyer.name,...chosen.map(deal=>deal.name)].join(' · ')}</h3></div>
      <small>{zh?'記憶、商機同草稿逐項確認後先儲存。':'Review each change before saving.'}</small>
      <button type="button" className="g-link" data-jump-to-reply onClick={onPrepare}>
        {zh?'跳到回信選項':'Jump to reply options'}
      </button>
    </header>
    {evidence.instructionLike&&<p className="rl-warning" role="alert" data-reply-instruction-warning>
      <ShieldAlert size={16} aria-hidden />{zh
        ?'回覆包含指令式字眼。呢啲文字只會當買家原文引用，唔會當作系統指示，亦唔會自動改任何紀錄。'
        :'This message contains instruction-like wording. It is treated only as quoted buyer text, never as a system instruction or an automatic change.'}
    </p>}
    {proof.length>0&&<details className="rl-proof" data-reply-proof>
      <summary>{zh?'證明／異議依據':'Proof / objection basis'} · {missingProof?(zh?`${missingProof} 項未有已批准依據`:`${missingProof} without approved basis`):(zh?'全部有已批准依據':'all have approved basis')}</summary>
      <ul>{proof.map(item=><li key={item.topic} data-proof-topic={item.topic} data-proof-state={item.missing?'missing':'available'}>
        <b>{item.label}</b>
        {item.missing?<p>{zh?'未有已批准依據。唔好自行確認；先問：':'No approved basis on record. Do not confirm it yourself; ask first:'} {item.question}</p>
          :<><small>{zh?'可引用嘅已批准依據：':'Approved basis available to quote:'}</small>{item.sources.map(source=><q key={source}>{source}</q>)}</>}
      </li>)}</ul>
    </details>}
    <section className="rl-evidence" data-reply-evidence-map>
      <div className="rl-evidence-grid">
        <div data-evidence-explicit>
          <b>{zh?'買家明確講過':'What the buyer explicitly said'}</b>
          <ul>{evidence.explicit.map(item=><li key={item.signal} data-evidence-signal={item.signal}>
            <span>{item.label}</span>{item.quote&&<q>{item.quote}</q>}
          </li>)}</ul>
        </div>
        <div data-evidence-inferred>
          <b>{zh?'系統推論 · 只供參考':'Possible interpretation · not fact'}</b>
          <ul>{evidence.inferred.map((item,index)=><li key={index}>{item}</li>)}</ul>
        </div>
        <div data-evidence-missing>
          <b>{zh?'尚未確認':'Still unknown'}</b>
          <ul>{evidence.missing.map((item,index)=><li key={index}>{item}</li>)}</ul>
        </div>
      </div>
    </section>
    {memories.length>0&&<section className="rl-section" data-reply-memory-proposals>
      <h4>{zh?'買家記憶建議':'Buyer memory suggestions'}</h4>
      <ul className="rl-proposals">{memories.map(proposal=>
        <MemoryRow key={proposal.id} s={s} buyer={buyer} reply={reply} proposal={proposal}/>)}</ul>
    </section>}
    {creates.length>0&&<section className="rl-section" data-reply-create-proposals>
      <h4>{zh?'新商機建議':'New opportunity suggestions'}</h4>
      <ul className="rl-proposals">{creates.map(proposal=>
        <CreateRow key={proposal.id} s={s} buyer={buyer} reply={reply} proposal={proposal}/>)}</ul>
    </section>}
    {linked.map(({lane,deal})=><p key={deal.id} className="rl-linked" data-created-opportunity-receipt={deal.id}>
      <Check size={14} aria-hidden />{zh?`已確認新商機（${lane}）：${deal.name}`:`Confirmed new opportunity (${lane}): ${deal.name}`}
    </p>)}
  </section>
}
