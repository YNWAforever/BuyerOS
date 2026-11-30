import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadModule} from './ts-loader.mjs';

const {applyDemoDraftEdit}=await loadModule('features/workspace/apply-demo-draft-edit.ts');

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

test('policyReviewed-only patch keeps status, revision, and approval',()=>{
  for(const status of ['Draft','In review','Approved']){
    for(const value of [true,false]){
      const before=draft({status,policyReviewed:!value});
      const after=applyDemoDraftEdit(before,{policyReviewed:value});
      assert.equal(after.policyReviewed,value);
      assert.equal(after.status,status);
      assert.equal(after.revision,3);
      assert.equal(after.approvedRevision,2);
      assert.equal(after.approvedAt,'2026-11-29T12:00:00.000Z');
      assert.equal(after.approver,'approver');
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

test('DemoWorkspace editDraft uses applyDemoDraftEdit and does not inline the old always-Draft write',()=>{
  const source=readFileSync(new URL('../features/workspace.tsx',import.meta.url),'utf8');
  const start=source.indexOf('function editDraft');
  const end=source.indexOf('function requestDemoReview');
  assert.ok(start>=0&&end>start);
  const editDraft=source.slice(start,end);
  assert.match(editDraft,/applyDemoDraftEdit\(d,patch\)/);
  assert.doesNotMatch(editDraft,/status:'Draft'/);
  assert.match(source,/from '\.\/workspace\/apply-demo-draft-edit'/);
});
