import type {KnowledgeDriftCode} from '../../../studio-pilot/contracts'
import type {KnowledgeEntry} from './model'

export type KnowledgeReuseDrift = {
  code:KnowledgeDriftCode
  sourceVersion:number
  copyVersion:number
  updateAvailable:boolean
}

export function knowledgeReuseDrift(copy:KnowledgeEntry, source:KnowledgeEntry|undefined,
  today:string):KnowledgeReuseDrift|undefined{
  if(!copy.sourceKnowledgeId||copy.status==='expired'||!source)return undefined
  const copyVersion=copy.sourceKnowledgeVersion??1
  const sourceVersion=source.version??1
  const expired=Boolean(source.reviewBy&&source.reviewBy<today)
  const retired=Boolean(source.retiredAt)||source.status==='expired'||
    (source.status==='approved'&&expired)
  if(retired){
    return {
      code:sourceVersion>=copyVersion?'source_retired':'source_changed',
      sourceVersion,copyVersion,updateAvailable:false,
    }
  }
  if(source.status!=='approved'){
    return sourceVersion>copyVersion?{
      code:'source_pending',sourceVersion,copyVersion,updateAvailable:false,
    }:undefined
  }
  if(sourceVersion>copyVersion)return {
    code:'source_updated',sourceVersion,copyVersion,updateAvailable:copy.status==='approved',
  }
  if(sourceVersion<copyVersion)return {
    code:'source_changed',sourceVersion,copyVersion,updateAvailable:false,
  }
  return undefined
}

const STOP_WORDS=new Set([
  'the','and','for','with','that','this','from','into','including','include','included',
  'our','your','their','are','was','were','will','can','not','but','all',
])

function terms(value:string){
  const text=value.toLowerCase()
  const result=new Set<string>()
  for(const word of text.match(/[a-z0-9]{3,}/g)??[])if(!STOP_WORDS.has(word))result.add(word)
  for(const run of text.match(/[\u4e00-\u9fff]{2,}/g)??[]){
    if(run.length===2)result.add(run)
    else for(let index=0;index<run.length-1;index+=1)result.add(run.slice(index,index+2))
  }
  return result
}

function shared(left:Set<string>,right:Set<string>){
  return [...left].filter(term=>right.has(term))
}

export function rankKnowledgeSuccessors(entry:KnowledgeEntry,candidates:KnowledgeEntry[]){
  const entryTitle=terms(entry.title)
  const entryBody=terms(entry.body)
  return candidates
    .filter(candidate=>candidate.id!==entry.id)
    .map(candidate=>({
      entry:candidate,
      roleMatch:candidate.role===entry.role,
      matched:[...new Set([
        ...shared(entryTitle,terms(candidate.title)),
        ...shared(entryBody,terms(candidate.body)),
      ])].slice(0,8),
      score:(candidate.role===entry.role?3:0)
        +shared(entryTitle,terms(candidate.title)).length*4
        +Math.min(shared(entryBody,terms(candidate.body)).length,8)*2,
    }))
    .sort((left,right)=>right.score-left.score
      ||left.entry.title.localeCompare(right.entry.title)
      ||left.entry.id.localeCompare(right.entry.id))
}
