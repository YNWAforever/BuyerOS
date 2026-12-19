import type { Lang } from './model'
import type { Room } from './session'

export type ProofTopic='certification'|'price'|'delivery'|'stock'|'guarantee'|'case'
export type ProofItem={topic:ProofTopic;label:string;sources:string[];missing:boolean;question:string}
const patterns:Record<ProofTopic,RegExp>={
  certification:/\bcertif\w*|\borganic\b|\baudit\w*|認證|有機|審核/i,
  price:/\b(?:price|pricing|quote|quotation|cost|discount|budget|fee|fees)\b|報價|價錢|價格|收費|費用|預算|折扣|平啲|便宜/i,
  delivery:/\b(?:lead[ -]?time|deliver\w*|shipment|shipping|dispatch|deadline)\b|交期|交貨|送貨|運送|出貨/i,
  stock:/\b(?:in stock|stock|availability|available|inventory)\b|存貨|現貨|庫存|供應/i,
  guarantee:/\b(?:guarantee\w*|warranty|refund|indemn\w*)\b|保證|保養|退款|賠償/i,
  case:/\b(?:case stud\w*|case example|proof|evidence|testimonial|reference customer|past results?)\b|案例|證明|參考個案|成功例子/i,
}
const labels:Record<ProofTopic,{en:string;zh:string}>={
  certification:{en:'Certification or audit',zh:'認證或審核'},
  price:{en:'Price or fees',zh:'價錢或費用'},
  delivery:{en:'Delivery or lead time',zh:'交期或送貨'},
  stock:{en:'Stock or availability',zh:'存貨或供應'},
  guarantee:{en:'Guarantee or warranty',zh:'保證或保養'},
  case:{en:'Cases or proof',zh:'案例或證明'},
}
const questions:Record<ProofTopic,{en:string;zh:string}>={
  certification:{en:'Which certification or document would your team like to see?',zh:'你哋團隊想睇邊份認證或文件？'},
  price:{en:'What quantities and scope would you like confirmed before we discuss pricing?',zh:'討論價錢前，想我哋先確認邊啲數量同範圍？'},
  delivery:{en:'What delivery date and destination should we confirm for you?',zh:'想我哋確認邊個送貨日期同目的地？'},
  stock:{en:'Which items and quantities would you like us to check availability for?',zh:'想我哋核對邊啲貨品同數量嘅供應？'},
  guarantee:{en:'Which guarantee or terms would you like us to confirm in writing?',zh:'你哋想我哋書面確認邊啲保證或條款？'},
  case:{en:'Which type of result or customer example would be most relevant to your team?',zh:'邊類成果或客戶例子最啱你哋團隊參考？'},
}
const negativeLine=/^\s*(?:no |not |do not|never|unapproved|未有|未經|沒有|唔好)/i

export function groundedProofCheck(room:Room,rawText:string,lang:Lang):ProofItem[]{
  if(!room.enabled)return []
  const zh=lang==='zh'
  const claims=(room.brand.approvedClaims??'').split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!negativeLine.test(line))
  const knowledge=(room.knowledgeEntries??[]).filter(entry=>entry.status==='approved'&&(!entry.language||entry.language===lang))
    .map(entry=>entry.body.trim()).filter(Boolean)
  const sources=[...new Set([...claims,...knowledge])]
  const items:ProofItem[]=[]
  for(const topic of Object.keys(patterns) as ProofTopic[]){
    const pattern=patterns[topic]
    if(!pattern.test(rawText))continue
    const matches=sources.filter(source=>pattern.test(source)).map(source=>source.slice(0,280))
    items.push({topic,label:labels[topic][lang],sources:matches.slice(0,3),missing:matches.length===0,
      question:questions[topic][lang]})
  }
  return items
}
