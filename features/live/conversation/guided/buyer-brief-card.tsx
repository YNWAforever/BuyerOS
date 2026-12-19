'use client'

import { ArrowRight, BookOpen, Inbox, ShieldAlert } from 'lucide-react'
import { readBuyerBrief } from './buyer-brief'
import type { Line } from './session'
import type { Studio } from './use-studio'
import './buyer-brief.css'

export function BuyerBriefCard({s,line}:{s:Studio;line:Line}){
  const {t,lang,room,thread}=s
  const result=readBuyerBrief({room,buyers:s.all,lang,temporary:s.isTemp,
    scope:{role:s.workspaceRole,actorId:s.actorId}},line)
  if(!result)return <p className="g-inform">{t('目前無法讀取買家簡報。','Buyer briefs are unavailable in this chat.')}</p>
  if(result.kind==='clarify')return <section className="bb-card" data-buyer-brief="clarify">
    <strong>{t('買家簡報','Buyer brief')}</strong>
    <p>{result.text}</p>
    <button className="g-link" onClick={()=>s.composer.current?.focus()}>{t('輸入買家名稱','Enter a buyer name')}<ArrowRight size={15}/></button>
  </section>
  const {buyer,mode,momentum,memory,latestDraft,deals,history,missing}=result
  const next=result.next
  const prep=result.prep
  const stopped=momentum.code==='opted_out'
  const assistant=thread.plan?.assistant
  const canReview=s.canWrite&&assistant?.reply&&!assistant.reply.unresolved&&!assistant.reply.approval?.outbound&&
    assistant.buyerId===buyer.id&&assistant.versions[buyer.id]===buyer.version&&thread.activeId===buyer.id&&
    (!stopped||assistant.reply.hold==='optout')
  const canResume=s.canWrite&&!stopped&&!assistant?.reply&&thread.working?.brandId===room.brand.id&&
    thread.working.buyerId===buyer.id&&thread.working.buyerVersion===buyer.version
  const questions=[
    {mode:'status',label:t('而家點？','Where are we?')},
    {mode:'why',label:t('點解？','Why?')},
    {mode:'missing',label:t('仲差咩？','What’s missing?')},
    {mode:'history',label:t('之前講過咩？','What happened last time?')},
    {mode:'next',label:t('下一步點問？','What should I ask?')},
    {mode:'prep',label:t('通話準備','Call prep')},
    {mode:'ready',label:t('適唔適合報價？','Ready for a quote?')},
    {mode:'nudge',label:t('跟進建議','Follow-up wording')},
  ]
  const simple=s.simple
  const primaryMode=stopped?undefined:['discovery','no_opportunity'].includes(momentum.code)?'next':'nudge'
  const others=questions.filter(question=>question.mode!==mode)
  const primary=others.find(question=>question.mode===primaryMode)
  const secondary=others.filter(question=>question.mode!==primaryMode)
  const showPrimary=canReview||canResume||Boolean(!stopped&&s.pilot&&s.canWrite&&thread.activeId===buyer.id)
  return <section className="bb-card" aria-label={t('買家簡報','Buyer brief')} data-buyer-brief={mode}
    data-brief-buyer={buyer.name} data-momentum={momentum.code} data-simple={simple?'true':'false'}>
    <header>
      <div><small>{room.brand.name} · {t('買家簡報','Buyer brief')}</small><h2>{buyer.name}</h2></div>
      <span className="bb-status">{stopped&&<ShieldAlert size={15} aria-hidden/>}{momentum.label}</span>
    </header>
    {(mode==='status'||mode==='why'||stopped)&&<div className="bb-focus" data-brief-reason>
      {mode==='why'&&<strong>{t('判斷依據','Why this status')}</strong>}
      <p>{momentum.reason}</p><p>{momentum.action}</p>
    </div>}
    {mode==='missing'&&<div data-brief-missing>
      <h3>{t('仍待確認','Still to confirm')}</h3>
      {missing.length?missing.map(item=><p key={item}>{item}</p>):
        <p>{t('現有商機冇列明尚欠資料。','No outstanding questions listed for these opportunities.')}</p>}
    </div>}
    {mode==='history'&&<div data-brief-history>
      <h3>{t('最近紀錄','Recent activity')}</h3>
      {history.length?<ol>{history.map((item,index)=><li key={index}>
        <time dateTime={item.at}>{item.at.slice(0,10)}</time><span>{item.text}</span>
      </li>)}</ol>:<p>{t('暫時未有已儲存紀錄。','No activity recorded yet.')}</p>}
    </div>}
    {mode==='next'&&next&&<div data-brief-next>
      <h3>{t('建議下一步','Suggested next step')}</h3>
      <p>{next.reason}</p>
      <p>{next.action}</p>
      {next.dealName&&<small>{next.dealName}</small>}
      {next.question&&<blockquote data-brief-question>{next.question}</blockquote>}
      {next.question&&<button type="button" className="g-btn" data-brief-use-question disabled={!!thread.compose.trim()}
        onClick={()=>{s.update({...thread,compose:next.question!});s.composer.current?.focus()}}>
        {t('放入輸入框','Put in composer')}
      </button>}
      {(momentum.code==='due'||momentum.code==='overdue')&&<button type="button" className="g-link"
        onClick={()=>s.setPanel('today')}>{t('打開 Today','Open Today')}</button>}
    </div>}
    {mode==='prep'&&prep&&<div data-brief-prep>
      <h3>{t('今次目標','Call goal')}</h3>
      <p>{prep.goal}</p>
      <h3>{t('已確認','Confirmed')}</h3>
      {prep.confirmed.length?prep.confirmed.map(item=><p key={item}>{item}</p>):
        <p>{t('未有已確認資料。','Nothing confirmed yet.')}</p>}
      <h3>{t('仍待確認','Still unknown')}</h3>
      {prep.unknown.length?prep.unknown.map(item=><p key={item}>{item}</p>):
        <p>{t('現有紀錄冇列明缺漏。','No gaps listed.')}</p>}
      <h3>{t('要注意','Watch for')}</h3>
      {prep.concerns.map(item=><p key={item}>{item}</p>)}
      <h3>{t('建議問題','Questions to ask')}</h3>
      {prep.questions.length?<ol>{prep.questions.map(item=><li key={item}>
        <span>{item}</span>
        <button type="button" className="g-link" data-brief-use-question disabled={!!thread.compose.trim()}
          onClick={()=>{s.update({...thread,compose:item});s.composer.current?.focus()}}>
          {t('放入輸入框','Use')}
        </button>
      </li>)}</ol>:<p>{t('而家唔建議提問。','No question is suggested right now.')}</p>}
    </div>}
    {mode==='ready'&&result.ready&&<div data-brief-ready data-ready-verdict={result.ready.verdict}>
      <h3>{result.ready.target==='quote'?t('報價就緒檢查','Quote readiness'):t('提案就緒檢查','Proposal readiness')}</h3>
      <p>{result.ready.summary}</p>
      {result.ready.deals.map(deal=><section key={deal.name}>
        <b>{deal.name}</b><small>{deal.stage}</small>
        <h3>{t('已有紀錄','Already recorded')}</h3>
        {deal.met.map(item=><p key={item}>{item}</p>)}
        <h3>{t('仍欠','Still missing')}</h3>
        {deal.missing.length?deal.missing.map(item=><p key={item.label}>
          {item.label}
          <button type="button" className="g-link" data-brief-use-question disabled={!!thread.compose.trim()}
            onClick={()=>{s.update({...thread,compose:item.question});s.composer.current?.focus()}}>{item.question}</button>
        </p>):<p>{t('呢個商機冇列明缺口。','No gaps listed for this opportunity.')}</p>}
      </section>)}
    </div>}
    {mode==='nudge'&&result.nudge&&<div data-brief-nudge data-nudge-kind={result.nudge.kind}>
      <h3>{result.nudge.kind==='stop'?t('唔好追','Do not follow up'):result.nudge.kind==='wait'?t('暫時等待','Wait for now'):result.nudge.kind==='review'?t('先核對現有工作','Review existing work first'):t('可以準備跟進','Suggested check-in')}</h3>
      <p>{result.nudge.reason}</p>
      {result.nudge.sendOn&&<small>{t('建議日期','Suggested date')} · {result.nudge.sendOn}</small>}
      {result.nudge.text&&<><blockquote data-brief-nudge-text>{result.nudge.text}</blockquote>
        <button type="button" className="g-btn" data-brief-use-question disabled={!!thread.compose.trim()}
          onClick={()=>{s.update({...thread,compose:result.nudge!.text!});s.composer.current?.focus()}}>
          {t('放入輸入框','Put in composer')}
        </button></>}
    </div>}
    {mode==='status'&&<>
      {deals.length>0&&<div data-brief-deals>
        <h3>{t('活躍商機','Active opportunities')} · {deals.length}</h3>
        <ul>{deals.map(deal=><li key={deal.id} data-brief-deal={deal.id}>
          <b>{deal.name}</b><span>{[deal.stage,!stopped&&deals.length>1?deal.momentum.label:'',!stopped&&deal.due].filter(Boolean).join(' · ')}</span>
        </li>)}</ul>
      </div>}
      <div className="bb-records">
        <div data-brief-memory><h3>{t('已確認記憶','Confirmed memory')}</h3>
          <p>{memory?[memory.detail||memory.topics.join(' · '),memory.timing].filter(Boolean).join(' · '):t('未有已確認記憶','None confirmed yet')}</p>
        </div>
        <div data-brief-draft><h3>{t('最新私人草稿','Latest private draft')}</h3>
          <p>{latestDraft?.subject||t('未有已儲存草稿','No saved draft')}</p>
          {latestDraft&&<small>{[latestDraft.opportunity,latestDraft.date.slice(0,10)].filter(Boolean).join(' · ')}</small>}
        </div>
      </div>
    </>}
    {!simple&&<div className="g-flex" data-brief-actions>
      {others.map(question=><button type="button" key={question.mode}
        className="g-btn" data-brief-ask={question.mode} disabled={!!thread.compose.trim()||!s.canWrite}
        onClick={()=>void s.send(question.label)}>{question.label}</button>)}
    </div>}
    {simple&&<>
      {primary&&<div className="bb-primary" data-brief-primary-actions>
        <button type="button" className="g-btn" data-brief-primary data-brief-ask={primary.mode} disabled={!!thread.compose.trim()||!s.canWrite}
          onClick={()=>void s.send(primary.label)}>{primary.label}<ArrowRight size={14} aria-hidden/></button>
      </div>}
      {secondary.length>0&&<details className="bb-more" data-brief-more>
        <summary>{t('更多','More')} · {t('其他查看方式','Other views')}</summary>
        <div className="g-flex">
          {secondary.map(question=><button type="button" key={question.mode}
            className="g-btn" data-brief-ask={question.mode} disabled={!!thread.compose.trim()||!s.canWrite}
            onClick={()=>void s.send(question.label)}>{question.label}</button>)}
          <button type="button" className="g-link" data-brief-details onClick={()=>s.showEvidence(buyer.id)}>
            <BookOpen size={15} aria-hidden/>{t('買家資料','Buyer details')}
          </button>
          {canResume&&<button type="button" className="g-link" data-brief-resume onClick={s.resumeDraft}>
            {t('繼續草稿','Continue draft')}<ArrowRight size={14} aria-hidden/>
          </button>}
        </div>
      </details>}
    </>}
    <footer>
      {canReview?<button type="button" className="g-link" data-brief-review data-brief-primary-action onClick={()=>{
        s.update({...thread,log:[...thread.log.slice(0,-1),{...line,buyerBrief:{...line.buyerBrief!,closed:true}}]})
      }}>{t('返回核對回覆','Return to reply review')}<ArrowRight size={14} aria-hidden/></button>:
        showPrimary&&!stopped&&s.pilot&&s.canWrite&&thread.activeId===buyer.id&&<button type="button" className="g-link"
          data-brief-analyze onClick={()=>s.setPanel('buyerReply')}>
          <Inbox size={15} aria-hidden/>{t('分析買家回覆','Analyze buyer reply')}
        </button>}
      {!simple&&<button type="button" className="g-link" data-brief-details onClick={()=>s.showEvidence(buyer.id)}>
        <BookOpen size={15} aria-hidden/>{t('買家資料','Buyer details')}
      </button>}
      {canResume&&!simple&&<button type="button" className="g-link" data-brief-resume onClick={s.resumeDraft}>
        {t('繼續草稿','Continue draft')}<ArrowRight size={14} aria-hidden/>
      </button>}
      <small>{t('只讀本機紀錄','Local records only')}</small>
    </footer>
  </section>
}
