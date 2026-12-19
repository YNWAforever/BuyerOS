import type { Buyer, DocumentCitation, Lang, ProjectData } from './model'
import { channelLabel, defaultMeetingQuestions, type PackSource } from './playbook-pack'
import type { Line, Thread } from './session'
import { message } from './route'

export function citationLabel(citation:DocumentCitation){
  const heading=citation.heading&&!citation.docName.endsWith(citation.heading)?citation.heading:undefined
  return [citation.docName,heading,citation.chunkId].filter(Boolean).join(' · ')
}

// Retain a compact, dated record of the decision when the interactive card changes.
// Unsaved memory proposals and raw draft bodies do not enter the transcript.
export function historyFor(thread:Thread,lang:Lang,buyers:Buyer[],source?:ProjectData['source'],playbook?:PackSource):Thread{
  if(thread.stage==='report'&&thread.log.at(-1)?.buyerBrief)return thread
  const {stage,brief}=thread
  const t=(zh:string,en:string)=>lang==='zh'?zh:en
  const buyer=buyers.find(b=>b.id===thread.activeId)
  const chosen=thread.selected.map(id=>buyers.find(b=>b.id===id)).filter(b=>b!==undefined)
  // A multi-skill reply can show the file beside a shortlist or draft.
  // Archive the verified answer once, never a carried-over answer from a later step.
  const result=thread.plan?.assistant
  const answer=result?.document
  const documentCitations=answer?.citations??(answer?.citation?[answer.citation]:[])
  const documentDone=result?.steps.some(step=>step.action==='document'&&step.status==='done')
  const brandCitations=stage!=='document'&&documentDone&&answer?.supported&&documentCitations.length?documentCitations:undefined
  const includeSource=!brandCitations&&stage!=='document'&&thread.source&&source?.version&&result&&answer?.supported&&
    result.sourceVersion===source.version&&thread.citationVersion===source.version&&
    result.citations.includes('document')&&documentDone
  const prior=brandCitations&&answer
    ?message(thread,{by:'assistant',text:answer.title+' '+answer.detail,citations:brandCitations})
    :includeSource
    ?message(thread,{by:'assistant',text:answer.title+' '+answer.detail,citation:true})
    :thread
  const append=(text:string,extra:Partial<Line>={})=>message(prior,{by:'assistant',text,...extra})
  switch(stage){
    case 'report':{
      if(result?.reply)return buyer?append(buyer.name+' · '+(result.reply.draft?t('私人回信預覽','Private reply preview'):
        t('買家回覆分析','Buyer reply review')),{buyerId:buyer.id}):append(t('請確認回覆來自邊間買家','Choose the sender'))
      if(result?.opportunity)return buyer?append(buyer.name+' · '+t('商機紀錄','Opportunity review'),{buyerId:buyer.id}):
        append(t('揀買家睇商機','Choose a buyer to view opportunities'))
      const review=result?.review
      if(!review)return prior
      if(review.kind==='policy')return append(t('已檢視品牌跟進規則','Reviewed the brand follow-up rule'))
      if(review.kind==='choose')return append(t('請揀一間買家','Choose one buyer'))
      return buyer?append(buyer.name+' · '+t('跟進筆記','Follow-up notes'),{buyerId:buyer.id}):prior
    }
    case 'choose':return append(t('比較現有名單嘅渠道。想先睇邊一個？','Which channel should we check first in the existing list?'))
    case 'shortlist':{
      if(!chosen.length)return prior
      const label=brief.channel?channelLabel(brief.channel,playbook,lang):t('候選買家','Shortlist')
      const list=append(label+' · '+chosen.length)
      return chosen.reduce((result,b)=>message(result,{by:'assistant',buyerId:b.id,
        text:b.name+' · '+b.date+'\n'+b.signal[lang]}),list)
    }
    case 'draft':{
      const draft=thread.working?append(t('電郵草稿 · 未寄出','Email draft · Unsent')+' · '+(buyer?.name??'')+
        '\n'+thread.working.subject,{buyerId:thread.working.buyerId}):prior
      return result?.questions.length?message(draft,{by:'assistant',buyerId:result.buyerId,
        text:[t('會議問題','Meeting questions'),...result.questions].join('\n')}):draft
    }
    case 'document':{
      if(answer?.supported&&documentCitations.length)return append(answer.title+' '+answer.detail,{citations:documentCitations})
      if(answer&&(thread.sourceIds?.length??0)>0)return append(answer.title+' '+answer.detail)
      if(!thread.source||!source)return append(t('等你確認參考文件。','Waiting for your source selection.'))
      const legacy=answer??documentAnswer(source,thread.log.at(-1)?.text??'',lang)
      return append(legacy.title+' '+legacy.detail,{citation:true})
    }
    case 'meeting':return buyer&&thread.plan?.assistant?.questions.length?
      append([t('會議重點 · ','Meeting priority · ')+buyer.name,...thread.plan.assistant.questions].join('\n'),{buyerId:buyer.id}):
      buyer?append([t('會議重點 · ','Meeting priority · ')+buyer.name,
      buyer.question[lang],...defaultMeetingQuestions(playbook).map(question=>question[lang])].join('\n'),{buyerId:buyer.id}):prior
    case 'gap':return append(t('未能確認連鎖餐廳。','No restaurant chains confirmed.'))
    case 'recipient':return append(t('想揀邊間公司？','Which company should we use?'))
    case 'blocked':{
      if(thread.blockedBy==='language')return append(t('呢個語言未有已批准答案。','No approved answer in this language yet.'))
      if(thread.blockedBy==='writing')return append(t('未能安全地準備回覆。','A safe response could not be prepared.'))
      if(thread.blockedBy==='eligibility')return append(t('要先核對買家資格。','Buyer review is required before drafting.'))
      if(thread.blockedBy==='access')return append(t('可以比較買家，但未有起草權限。','Comparison is available, but drafting needs permission.'))
      if(thread.blockedBy==='stale'){
        const knowledge=(thread.log??[]).some(line=>line.citations?.some(citation=>citation.docId.startsWith('knowledge:')))
        if(knowledge)return append(t('品牌答案已更新或停用，請重新提問。','A brand answer changed or was retired. Ask again to use current approved knowledge.'))
        return append(t('所選依據已更新，請重新提問。','The selected evidence changed. Ask again to use the current version.'))
      }
      return append(t('未有寄出電郵。','No email was sent.'))
    }
    case 'list':return append(t('請揀已儲存嘅名單。','Choose a saved shortlist.'))
    case 'clarify':return append(t('想先處理邊一項？','What would you like to do first?'))
    case 'unavailable':return append(t('現有名單未有合適買家。','No buyers matched that request.'))
    default:return prior
  }
}

export function documentAnswer(source:NonNullable<ProjectData['source']>,question:string,lang:Lang){
  const t=(zh:string,en:string)=>lang==='zh'?zh:en
  const passage=source.excerpt
  const terms=/price|terms|certif|lead[ -]time|rights|價格|價錢|交貨|認證|品牌權利/i.test(question)
  if(terms&&/No price, certification, lead-time or brand-rights claims are approved/i.test(passage))return {
    title:t('商業條款仍未獲批。','Commercial terms are still unapproved.'),
    detail:t('文件未確認價格、認證、交貨期或品牌權利。','The document confirms no pricing, certifications, lead times or brand rights.'),
  }
  const pilot=/channel|pilot|市場|渠道|試點|產品|product|market|地區|種類|邊類買家|buyer types?|buyer segment/i.test(question)
  if(!terms&&pilot&&/Thai rice for a proposed Great Britain wholesale, retail and foodservice pilot/i.test(passage))return {
    title:t('建議試點包括批發、零售同餐飲三個渠道。','The proposed pilot covers wholesale, retail and foodservice.'),
    detail:t('建議喺英國試推泰國米。','The proposal covers Thai rice in Great Britain.')+
      (/SKUs and specifications await Golden Resources approval/i.test(passage)?
        t('實際品牌、貨品編號同規格仍要 Golden Resources 批准。',' Golden Resources still needs to approve the brands, SKUs and specifications.'):''),
  }
  return {title:t('呢段節錄未能確認答案。','This passage does not establish an answer.'),
    detail:t('可以打開原文核對，或者問試點渠道同商業條款。','Open the passage to check the wording, or ask about pilot channels and commercial terms.')}
}
