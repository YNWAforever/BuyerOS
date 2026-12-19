import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'

registerHooks({
  resolve(s,c,next){try{return next(s,c)}catch(e){if(s.startsWith('.'))try{return next(s+'.ts',c)}catch{}throw e}},
  load(u,c,next){if(/\.ts$/.test(u))return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(u),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};return next(u,c)},
})

const {newRoom,start}=await import('../features/live/conversation/guided/session.ts')
const {applyTurn}=await import('../features/live/conversation/guided/assistant.ts')
const {citationLabel,historyFor}=await import('../features/live/conversation/guided/history.ts')

const brand={id:'northstar',name:'Northstar Advisory',project:'Singapore · Advisory',market:'Singapore',
  product:'Sales operations advisory',positioning:'',tone:'Direct',criteria:'B2B sales leaders',exclusions:''}
const room=newRoom(brand)
const citation={docId:'northstar-doc',docName:'northstar-advisory.md',sourceType:'md',chunkId:'c2',
  heading:'Deliverables',excerpt:'Deliverables include a forecast model and weekly operating cadence.'}
const answer={title:'Deliverables include a forecast model and weekly operating cadence.',
  detail:'From the selected document northstar-advisory.md, section “Deliverables”.',supported:true,citation}
const documentResult={mode:'simulation',view:'document',order:[],groups:[['document']],emailState:'none',
  steps:[{id:'document',action:'document',skill:'understand-documents',status:'done',requires:[]}],
  questions:[],emails:[],meetingLanguage:'en',gentle:false,rememberShort:false,batch:false,resume:false,
  document:answer,citations:['document'],versions:{},remaining:[],invalidated:[]}
const documentPlan={id:'turn-1',brief:start(room).brief,steps:documentResult.steps,decision:'document',assistant:documentResult}

test('Northstar document reply cites its passage and does not wait for TC-01 confirmation',()=>{
  const fresh={...start(room),sourceIds:[citation.docId]}
  const next=applyTurn(fresh,room,[],'en','What deliverables are included in the brief?',documentPlan,true)
  assert.equal(next.stage,'document')
  assert.equal(next.id,fresh.id)
  assert.equal(next.awaitingSource,false)
  assert.deepEqual(next.sourceIds,[citation.docId])
  assert.equal(citationLabel(next.plan.assistant.document.citation),'northstar-advisory.md · Deliverables · c2')
  const archived=historyFor(next,'en',[],undefined)
  assert.deepEqual(archived.log.at(-1).citations,[citation])
  assert.equal(archived.log.at(-1).citation,undefined)
})

test('later selection changes keep the earlier reply citation intact in the same transcript',()=>{
  const first={...start(room),sourceIds:[citation.docId]}
  const answered=applyTurn(first,room,[],'en','What deliverables are included in the brief?',documentPlan,true)
  const prior=historyFor(answered,'en',[],undefined)
  const shortlist={mode:'simulation',view:'shortlist',order:['B01'],groups:[['compare']],emailState:'none',
    steps:[{id:'compare',action:'compare',skill:'review-buyers',status:'done',requires:[]}],
    questions:[],emails:[],meetingLanguage:'en',gentle:false,rememberShort:false,batch:false,resume:false,
    citations:[],versions:{B01:1},remaining:[],invalidated:[]}
  const plan={id:'turn-2',brief:first.brief,steps:shortlist.steps,decision:'shortlist',assistant:shortlist}
  const changed={...prior,sourceIds:['another-document']}
  const next=applyTurn(changed,room,[],'en','Show buyers',plan,true)
  assert.deepEqual(next.sourceIds,['another-document'])
  assert.deepEqual(next.log.filter(line=>line.citations?.length).map(line=>line.citations[0]),[citation])
  const archived=historyFor(next,'en',[],undefined)
  assert.deepEqual(archived.log.filter(line=>line.citations?.length).map(line=>line.citations[0]),[citation])
})

test('a source-waiting legacy document turn still marks awaiting confirmation',()=>{
  const result={...documentResult,document:{title:'Waiting',detail:'Choose a file',supported:false},citations:[],
    steps:[{id:'document',action:'document',skill:'understand-documents',status:'choice',reason:'select_source',requires:[]}]}
  const plan={id:'turn-wait',brief:start(room).brief,steps:result.steps,decision:'document',assistant:result}
  const next=applyTurn(start(room),room,[],'en','Read the file',plan,true)
  assert.equal(next.awaitingSource,true)
})

test('a pending question resumes from selected files without enabling legacy TC-01',()=>{
  const fresh={...start(room),sourceIds:[citation.docId],source:false,awaitingSource:true}
  const result={...documentResult,document:{...answer,citations:[citation]}}
  const plan={...documentPlan,id:'turn-source',assistant:result}
  const next=applyTurn(fresh,room,[],'en','What deliverables are included in the brief?',plan,true,{kind:'source'})
  assert.equal(next.source,false)
  assert.equal(next.awaitingSource,false)
  assert.equal(next.log.length,0)
  assert.deepEqual(next.sourceIds,[citation.docId])
  assert.deepEqual(next.plan.assistant.document.citations,[citation])
})

test('multiple citations from selected files stay together in the archived reply',()=>{
  const second={...citation,docId:'northstar-plan',docName:'action-plan.md',heading:'Owners',chunkId:'c2',
    excerpt:'The engagement lead owns the action plan.'}
  const multi={...documentResult,document:{...answer,citations:[citation,second]}}
  const fresh={...start(room),sourceIds:[citation.docId,second.docId]}
  const next=applyTurn(fresh,room,[],'en','What deliverables are included in the brief?',
    {...documentPlan,id:'turn-multi',assistant:multi},true)
  const archived=historyFor(next,'en',[],undefined)
  assert.deepEqual(archived.log.at(-1).citations,[citation,second])
})
