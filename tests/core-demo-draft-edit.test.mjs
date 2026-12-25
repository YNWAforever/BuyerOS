import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadModule} from './ts-loader.mjs';

const {applyDemoDraftEdit}=await loadModule('features/workspace/apply-demo-draft-edit.ts');
const {parseDemoStore,parseDemoDrafts,demoSaveSnapshot}=await loadModule('services/live/storage.ts');
const {seed}=await loadModule('data/demo/fixtures.ts');

function draft(changes={}){
  return {
    id:'draft-1',projectId:'p',workspaceId:'w',dataMode:'demo',buyerId:'buyer-1',
    recipient:'purchasing@example.test',subject:'Subject',body:'Body',
    revision:3,status:'In review',approvedRevision:2,approver:'approver',
    approvedAt:'2026-11-29T12:00:00.000Z',policyReviewed:false,sender:'Sender',
    delivery:'Not connected',followup:'',objective:'Objective',tone:'Professional',
    language:'English',valueProposition:'Value',...changes,
  };
}

test('policyReviewed-only patch keeps unapproved work and revokes approval when unchecked',()=>{
  for(const status of ['Draft','In review','Approved']){
    for(const value of [true,false]){
      const before=draft({status,policyReviewed:!value});
      const after=applyDemoDraftEdit(before,{policyReviewed:value});
      assert.equal(after.policyReviewed,value);
      const revoked=status==='Approved'&&!value;
      assert.equal(after.status,revoked?'Draft':status);
      assert.equal(after.revision,revoked?4:3);
      assert.equal(after.approvedRevision,revoked?undefined:2);
      assert.equal(after.approvedAt,revoked?undefined:'2026-11-29T12:00:00.000Z');
      assert.equal(after.approver,revoked?undefined:'approver');
      assert.equal(before.policyReviewed,!value);
    }
  }
});

test('any other patch returns Draft, bumps revision, and clears approval',()=>{
  const patches=[
    {subject:'Edited'},
    {body:'Edited'},
    {sender:'Edited'},
    {recipient:'other@example.test'},
    {tone:'Warm'},
    {policyReviewed:true,subject:'Edited'},
  ];
  for(const status of ['In review','Approved','Draft']){
    for(const patch of patches){
      const after=applyDemoDraftEdit(draft({status}),patch);
      assert.equal(after.status,'Draft',JSON.stringify({status,patch}));
      assert.equal(after.revision,4);
      assert.equal(after.approvedRevision,undefined);
      assert.equal(after.approvedAt,undefined);
      for(const [key,value] of Object.entries(patch))assert.equal(after[key],value);
    }
  }
});

test('DemoWorkspace edits invalidate approval and local restore rejects malformed free-text state',()=>{
  const source=readFileSync(new URL('../features/workspace.tsx',import.meta.url),'utf8');
  const start=source.indexOf('function editDraft');
  const end=source.indexOf('function requestDemoReview');
  assert.ok(start>=0&&end>start);
  const editDraft=source.slice(start,end);
  assert.match(editDraft,/applyDemoDraftEdit\(d,patch\)/);
  assert.doesNotMatch(editDraft,/status:'Draft'/);
  assert.match(source,/from '\.\/workspace\/apply-demo-draft-edit'/);
  const valid=seed();
  assert.deepEqual(parseDemoStore(JSON.stringify(valid),seed()),valid);
  const missingCosts={...valid};delete missingCosts.costs;
  assert.equal(parseDemoStore(JSON.stringify(missingCosts),valid),null);
  assert.equal(parseDemoStore(JSON.stringify({...valid,costs:{length:0}}),valid),null);
  assert.equal(parseDemoStore(JSON.stringify({...valid,companies:valid.companies.map((c,i)=>i?c:{...c,evidence:null})}),valid),null);
  const localDraft=draft({recipient:'purchasing@acme.example'});
  assert.deepEqual(parseDemoDrafts(JSON.stringify([localDraft])),[localDraft]);
  assert.equal(parseDemoDrafts(JSON.stringify([{...draft(),recipient:null}])),null);
  const privateReason='private suppression reason';
  const original={...valid,companies:valid.companies.map((c,i)=>i?c:{...c,note:'private note',activity:[...c.activity,'2026-12-24 · Suppression changed. '+privateReason]}),drafts:[draft()]};
  const saved=demoSaveSnapshot(original,{defaultMarkets:'Germany, Netherlands, Belgium'});
  assert.equal(JSON.stringify(saved).includes(privateReason),false);
  assert.equal(JSON.stringify(saved).includes('private note'),false);
  assert.deepEqual(saved.drafts,[]);
  assert.equal(saved.companies.every(c=>c.activity.length===0),true);
  assert.equal(saved.companies[0].suppressed,original.companies[0].suppressed);
});
