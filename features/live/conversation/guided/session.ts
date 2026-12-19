import type { Brand, BrandDocument, Brief, Buyer, DocumentCitation, Draft, KnowledgeEntry, Lang, Memory, PlaybookConfig,
  PlaybookProposal, PlaybookTemplate, ProjectData, ReviewDecision } from './model'
import { primaryProduct } from './model'
import type { PilotPlan } from '../../../studio-pilot/contracts'
import type { BuyerNote } from './relationship'
import type { CadenceEvent, FollowupRecord } from './followup'
import type { BuyerContact, MailboxItem } from './inbox'

export type Stage = 'home' | 'choose' | 'shortlist' | 'document' | 'draft' | 'meeting'
  | 'report' | 'unavailable' | 'clarify' | 'profile' | 'recipient' | 'gap' | 'list' | 'blocked'
export type BuyerBriefMode = 'status' | 'why' | 'missing' | 'history' | 'next' | 'prep' | 'ready' | 'nudge'
export type Line = { by: 'user' | 'assistant'; text: string; citation?: boolean; citations?: DocumentCitation[]; buyerId?: string
  buyerBrief?: {mode:BuyerBriefMode; version?:number; closed?:boolean} }
export type Thread = {
  lastDealEvent?:string
  meeting?:BuyerNote
  previousMeetings?:BuyerNote[]
  plan?:PilotPlan; requestedBuyer?:string; awaitingSource?:boolean; citationVersion?:number
  blockedBy?:'access'|'eligibility'|'source'|'stale'|'language'|'writing'; changes?:string[]
  id: string; title: string; compose: string; log: Line[]; stage: Stage
  brief: Brief; previous: Brief[]; selected: string[]; working?: Draft; pending?: Record<string,Draft>
  source: boolean; proposal?: Memory; objection?: boolean; activeId?: string
  sourceIds?: string[]
  lastSearch?: boolean; chains?: boolean; intention?: 'meeting' | 'email' | 'followup'
}
export type Room = {
  documents?: BrandDocument[]
  knowledgeEntries?:KnowledgeEntry[]
  opportunities?:import('./opportunities').Opportunity[]
  playbookHistory?:PlaybookConfig[]
  playbookProposal?:PlaybookProposal
  followups?:FollowupRecord[]
  cadenceEvents?:CadenceEvent[]
  reviewDecisions?:ReviewDecision[]
  buyerContacts?:BuyerContact[]
  mailboxItems?:MailboxItem[]
  buyerNotes?:BuyerNote[]
  proposalBriefs?:import('./proposal-brief').ProposalBriefRecord[]
  versionFloor?:Record<string,number>
  brand: Brand; enabled: boolean; memories: Memory[]; threads: Thread[]; manual: Buyer[]
  drafts: (Draft & {threadId:string})[]; saved: {threadId:string; ids:string[]; brief:Brief}[]
  active?: string; fresh?: Thread
}
export type OnboardingState = {
  mode?: 'clean' | 'demo'
  profileConfirmed?: boolean
  demoOpen?: boolean
  sampleReplyDone?: boolean
}
export type Archive = { version: 1; current: string; rooms: Room[]; lang: 'en' | 'zh'; personal?:Memory[];
  onboarding?:OnboardingState; playbookLibrary?:PlaybookTemplate[] }
export const DEMO_BRAND_IDS = ['golden', 'harbour'] as const
export const ONBOARDING_BRAND_ID = 'brand-00000000-0000-4000-8000-000000000001'
export const PLACEHOLDER_BRAND_NAMES = { zh: '我的品牌', en: 'My brand' } as const
export const PLACEHOLDER_PROJECTS = { zh: '品牌起步', en: 'Getting started' } as const
export function isDemoBrand(id:string){return (DEMO_BRAND_IDS as readonly string[]).includes(id)}
export function isPlaceholderBrandName(name:string|undefined){
  return !name||(Object.values(PLACEHOLDER_BRAND_NAMES) as string[]).includes(name.trim())
}

export function cleanBrand(lang:Lang='zh'):Brand {
  return {
    id:ONBOARDING_BRAND_ID, name:PLACEHOLDER_BRAND_NAMES[lang],
    project:PLACEHOLDER_PROJECTS[lang], product:'', market:'',
    positioning:'', criteria:'', tone:'', exclusions:'', glossary:'',
    playbook:'wholesale', signature:'', defaultLanguage:lang, bannedPhrases:'',
    approvedClaims:'', aiModel:'mimo-v2.6-flash', aiBudgetUsd:0,
  }
}

export function localizePlaceholderBrand(room:Room,lang:Lang):Room {
  if(room.brand.id!==ONBOARDING_BRAND_ID)return room
  const placeholderName=room.brand.name===PLACEHOLDER_BRAND_NAMES.zh||room.brand.name===PLACEHOLDER_BRAND_NAMES.en
  const placeholderProject=room.brand.project===PLACEHOLDER_PROJECTS.zh||room.brand.project===PLACEHOLDER_PROJECTS.en
  const name=placeholderName?PLACEHOLDER_BRAND_NAMES[lang]:room.brand.name
  const project=placeholderProject?PLACEHOLDER_PROJECTS[lang]:room.brand.project
  return name===room.brand.name&&project===room.brand.project?room:{...room,brand:{...room.brand,name,project}}
}
export function cleanArchive(lang:Lang='zh'):Archive {
  const brand=cleanBrand(lang)
  return {version:1,current:brand.id,lang,rooms:[newRoom(brand)],onboarding:{
    mode:'clean',profileConfirmed:false,demoOpen:false,sampleReplyDone:false,
  }}
}

export function newRoom(brand:Brand):Room {
  return {brand, documents:[], enabled:true, memories:[], threads:[], drafts:[], saved:[], manual:[]}
}
export function start(room:Room):Thread {
  const market=room.brand.market, product=primaryProduct(room.brand.product)
  const channel=room.enabled?room.memories.find(m=>m.channel)?.channel:undefined
  const writing=room.enabled?room.memories.find(m=>/廣東話|中文|英文|cantonese|chinese|english/i.test(m.text)):undefined
  const language=writing
    ?(/廣東話|中文|cantonese|chinese/i.test(writing.text)?'zh':'en')
    :(room.brand.defaultLanguage??'en')
  const preferences=room.enabled?room.memories.map(m=>m.text).join(' '):''
  const concise=/短|精簡|簡短|簡潔|\b(short|brief|concise)\b/i.test(preferences+' '+(room.brand.tone??''))
  return {id:crypto.randomUUID(),title:'',compose:'',log:[],stage:'home',previous:[],
    selected:[],source:false,brief:{market,product,channel,count:3,language,email:false,revision:1,concise}}
}
export function record(room:Room,thread:Thread,temporary=false):Room {
  if(temporary)return room
  if(!thread.log.length)return {...room,active:undefined,fresh:thread}
  return {...room,active:thread.id,fresh:room.fresh?.id===thread.id?undefined:room.fresh,
    threads:[thread,...room.threads.filter(item=>item.id!==thread.id)]}
}
export function revise(thread:Thread,patch:Partial<Omit<Brief,'revision'>>):Thread {
  const before=thread.brief
  const next={...before,...patch}
  if((Object.keys(patch) as (keyof Brief)[]).every(key=>before[key]===next[key]))return thread
  const changed=before.market!==next.market||before.product!==next.product||before.channel!==next.channel
  next.revision=before.revision+1
  return {...thread,brief:next,previous:[...thread.previous,before],
    activeId:changed?undefined:thread.activeId,selected:changed?[]:thread.selected.slice(0,next.count)}
}
export function remember(room:Room,memory:Memory):Room {
  return {...room,memories:[memory,...room.memories.filter(m=>m.id!==memory.id&&m.text!==memory.text&&!(memory.channel&&m.channel))]}
}
export function saveDraft(room:Room,draft:Draft,threadId:string):Room {
  if(draft.brandId!==room.brand.id)return room
  const last=room.drafts.find(d=>d.buyerId===draft.buyerId)
  if(last&&last.kind===draft.kind&&last.subject===draft.subject&&last.body===draft.body&&last.threadId===threadId&&
    JSON.stringify(last.brief)===JSON.stringify(draft.brief)&&last.brandName===draft.brandName)return room
  const next=room.drafts.reduce((max,d)=>d.buyerId===draft.buyerId?Math.max(max,d.version):max,room.versionFloor?.[draft.buyerId]??0)+1
  const saved={...draft,threadId,id:crypto.randomUUID(),date:new Date().toISOString(),version:next}
  return {...room,drafts:[saved,...room.drafts]}
}
export function projectBuyers(room:Room,records:ProjectData[]):Buyer[] {
  return [...room.manual,...(records.find(p=>p.brand.id===room.brand.id)?.buyers??[])]
}
export function prefill(current:string,suggestion:string,starters:string[]) {
  if(!current.trim()||starters.includes(current))return suggestion
  if(current.endsWith(suggestion)||current.length+1+suggestion.length>4000)return current
  return current+'\n'+suggestion
}
export function scopeKey(actor:string,workspace:string) {
  return `buyeros:studio-review:1:${encodeURIComponent(actor)}:${encodeURIComponent(workspace)}`
}
export function archiveFor(projects:ProjectData[],lang:Lang='zh'):Archive {
  if(!projects.length)return cleanArchive(lang)
  const rooms=projects.map(({brand,source})=>{
    const room=newRoom(brand)
    if(!source)return room
    const thread=start(room)
    room.threads=[{...thread,stage:'document',title:'TC-01 · '+brand.name,source:true,log:[
      {by:'user',text:'TC-01 · Which channels are in the proposed pilot?'},
    ]}]
    return room
  })
  return {version:1,current:rooms[0].brand.id,lang:'zh',rooms}
}
export function loadArchive(raw:string|null,projects:ProjectData[]):Archive {
  if(raw)try{
    const saved=JSON.parse(raw) as Archive
    if(saved.version===1&&['en','zh'].includes(saved.lang)&&saved.rooms.some(r=>r.brand.id===saved.current)&&
      saved.rooms.every(r=>typeof r.brand.name==='string'&&[r.manual,r.drafts,r.saved,r.memories,r.threads].every(Array.isArray)&&
        r.drafts.every(d=>d.brandId===r.brand.id)&&r.threads.every(t=>Array.isArray(t.log)&&t.brief&&Array.isArray(t.selected))))return saved
  }catch{ /* An incompatible local review should not prevent opening Studio. */ }
  return archiveFor(projects)
}
