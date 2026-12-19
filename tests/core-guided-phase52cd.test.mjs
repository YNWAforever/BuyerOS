import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(name,context,next){
    return next(name.startsWith('.')&&!/\.[a-z]+$/.test(name)?`${name}.ts`:name,context)
  },
  load(url,context,next){
    if(!url.endsWith('.ts'))return next(url,context)
    return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{
      compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022},
    }).outputText}
  },
})

const folder='../features/live/conversation/guided/'
const {resolveBuyerBrief}=await import(folder+'buyer-brief.ts')
const {newRoom}=await import(folder+'session.ts')

const buyer={id:'long',name:'Longdan',version:3,eligibility:'accepted'}
const buyers=[buyer,{id:'hoo',name:'Hoo Hing',version:2,eligibility:'accepted'}]
const brand={id:'brand-qa',name:'QA',playbook:'wholesale',product:'Test',market:'UK'}
const update={kind:'update',id:'event-one',stage:'evaluation',date:'2026-12-15T05:00:00Z',
  gaps:['volume','timing'],timing:'',action:'Review',note:'Private note',topics:[]}
const deal={id:'pack',brandId:brand.id,buyerId:buyer.id,buyerVersion:3,name:'Retail pilot',events:[update]}
const room={...newRoom(brand),manual:buyers,opportunities:[deal]}
const ask=(text,extra={})=>resolveBuyerBrief({text,room,buyers,lang:'en',today:'2026-12-19',...extra})

test('Phase 52D lists missing quote details and a question for each gap',()=>{
  const ready=ask('Is Longdan ready for a quote?')
  assert.equal(ready.mode,'ready')
  assert.equal(ready.ready.verdict,'not_ready')
  assert.equal(ready.ready.target,'quote')
  assert.match(ready.ready.deals[0].missing.map(item=>item.label).join(' '),/Order volume|Stage is earlier/)
  assert.equal(ready.ready.deals[0].missing.find(item=>item.label==='Order volume').question,'What order volume are you considering?')
  assert.doesNotMatch(JSON.stringify(ready.ready),/Private note|guarantee/)
  assert.equal(ask('Longdan 係咪適合報價？',{lang:'zh'}).ready.target,'quote')
  assert.equal(ask('Is Longdan ready for a proposal?').ready.target,'proposal')
})

test('Phase 52D does not guess a buyer and blocks a stop request',()=>{
  assert.equal(ask('Is Acme ready for a quote?').kind,'clarify')
  assert.equal(ask('Ready for a quote?').kind,'clarify')
  const stop={id:'t',activeId:buyer.id,plan:{buyerId:buyer.id,assistant:{buyerId:buyer.id,versions:{long:3},
    reply:{sourceId:'s',signals:[],sizes:[],evidence:{},hold:'optout',unresolved:false,blocked:false}}}}
  const blocked=ask('Is Longdan ready for a quote?',{room:{...room,threads:[stop]}})
  assert.equal(blocked.ready.verdict,'stopped')
  assert.equal(blocked.ready.deals.length,0)
})

test('Phase 52D treats a quotation with no gaps as ready to prepare, not sent',()=>{
  const clear={...room,opportunities:[{...deal,events:[{...update,stage:'quotation',gaps:[]}]}]}
  const ready=ask('Is Longdan ready for a quote?',{room:clear})
  assert.equal(ready.ready.verdict,'ready_to_prepare')
  assert.match(ready.ready.summary,/nothing is sent/)
})
