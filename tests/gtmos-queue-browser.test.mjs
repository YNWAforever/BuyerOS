// Overview review queue journey on the emitted build with synthetic API records.
// No database, provider or production call: every /v1 response is declared here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,expect} from '@playwright/test';
import {createNeonFixtureProtocol,neonFixtureEnvironment,fixtureOrigin} from './e2e/fixtures/neon-fixture-protocol.mjs';
import {safeStaticPath} from '../scripts/serve-built-ui-fixture.mjs';

const builtEntry=resolve('.vercel/output/functions/__server.func/index.mjs');
const staticRoot=resolve('.vercel/output/static');
const ready=existsSync(builtEntry)&&existsSync(staticRoot);
const skip=ready?false:'build the app first: node scripts/run-vercel.mjs build';

const workspace='e0000000-0000-4000-8000-000000000001',project='e1000000-0000-4000-8000-000000000001',other='e3100000-0000-4000-8000-000000000001';
const kinds={awaiting_review:{review:'awaiting_review'},pending_approval:{approval:'pending'},unassigned:{queue:'unassigned'},failed_job:{status:'failed'},unknown_fit:{queue:'unknown'},unknown_acceptance:{acceptance:'unknown'}};
const buyerRow=(index,{name=`Buyer ${String(index).padStart(2,'0')}`}={})=>({id:`e3200000-0000-4000-8000-${String(index).padStart(12,'0')}`,
  workspace_id:workspace,project_id:project,contacts:[],fit:null,review:null,version:1,name,
  normalized_domain:`buyer${index}.example.test`,note:'',evidence_count:0,owner_membership_id:null});
// Two records share a trading name on page two; only the domain separates them.
const buyers=Array.from({length:24},(_,index)=>buyerRow(index+1,index+1>=23?{name:'Northwind'}:{}));
const target=buyers[22];
const contentTypes={'.js':'application/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2'};
const pageData=items=>({items,offset:0,limit:100,total:items.length});
const envelope=data=>({data,data_mode:'live',request_id:crypto.randomUUID()});
const failure=(status,code,message)=>({error:{code,message},request_id:crypto.randomUUID()});
const opening=`/app/overview?workspace=${workspace}&project=${project}`;

async function mount(t,rows=buyers){
  Object.assign(process.env,neonFixtureEnvironment,{NODE_ENV:'test',BUYEROS_API_BASE_URL:'http://127.0.0.1:8000'});
  const {default:built}=await import(pathToFileURL(builtEntry).href);
  const auth=createNeonFixtureProtocol({subject:'fixture-reviewer'});
  const dataset=rows.map(row=>({...row}));
  const state={failPage:true,denyBuyer:false,role:'reviewer',locale:'en',remaining:[...dataset],snapshots:new Map(),
    prep:null,intent:null,writes:0,reviews:0,pageReads:0,blockReview:false};
  const projects=[{id:project,status:'active',name:'Pilot'},{id:other,status:'active',name:'Other'}];
  const threadId=crypto.randomUUID(),prepId=crypto.randomUUID(),revisionId=crypto.randomUUID();
  const origin={discussion_id:threadId,discussion_version:3};
  const browser=await chromium.launch();
  const context=await browser.newContext({baseURL:fixtureOrigin,viewport:{width:1260,height:900},hasTouch:true});
  const page=await context.newPage();
  page.setDefaultTimeout(8500);
  page.on('pageerror',error=>t.diagnostic(`browser exception: ${error.message.slice(0,300)}`));

  async function api(){
    const request=contextRoute.request,url=contextRoute.url;
    const path=url.pathname;
    if(path==='/v1/workspaces')return pageData([{id:workspace,name:'Queue fixture',roles:[state.role],membership_id:'fixture-member'}]);
    if(path.endsWith('/preferences'))return {locale:state.locale,version:1};
    if(path.endsWith('/projects'))return pageData(projects);
    if(projects.some(item=>path.endsWith(`/projects/${item.id}`)))return {...projects.find(item=>path.endsWith(item.id)),version:1,workspace_id:workspace};
    if(path.endsWith('/sales-tasks/capability'))return {admission_enabled:true};
    if(path.endsWith('/work-queue'))return {as_of:new Date().toISOString(),items:Object.entries(kinds).map(([kind,filters])=>({kind,filters,
      count:kind==='awaiting_review'?state.remaining.length:kind==='unassigned'?dataset.filter(row=>!row.owner_membership_id).length:
        kind==='unknown_fit'?dataset.filter(row=>!row.fit).length:0}))};
    if(/\/(icp-versions|evidence|offer-documents|lead-reviews)$/.test(path))return pageData([]);
    if(path.endsWith('/lead-workflow')){
      const id=/\/buyers\/([0-9a-f-]{36})\/lead-workflow$/.exec(path)?.[1];
      const row=dataset.find(item=>item.id===id)??target;
      return {buyer_id:row.id,company_name:row.name,source_check_ids:[],reviews:[],observations:[]};
    }
    if(path.endsWith('/lead-preparations'))return pageData(state.prep?[state.prep]:[]);
    if(path.endsWith(`/lead-preparations/${prepId}`))return state.prep;
    if(path.endsWith(`/lead-preparations/${prepId}/revisions`)){
      assert.equal(url.searchParams.get('revision_id'),revisionId,'history is pinned to one revision');
      return pageData([{id:revisionId,preparation_id:prepId,revision_number:1,content:state.prep.content}]);
    }
    if(path.endsWith('/lead-intents')&&request.method()==='GET')return pageData(state.intent&&!state.intent.acknowledged_at?[state.intent]:[]);
    if(path.endsWith('/lead-intents')&&request.method()==='POST'){
      const body=request.postDataJSON();
      state.intent={...body,id:crypto.randomUUID(),workspace_id:workspace,project_id:project,expected_version:body.expected_version??null,
        state:'prepared',prepare_key:request.headers()['idempotency-key'],submission_key:crypto.randomUUID()};
      return state.intent;
    }
    if(state.intent&&path.endsWith(`/lead-intents/${state.intent.id}`))return state.intent;
    if(state.intent&&path.endsWith(`/${state.intent.id}/apply`)){
      if(state.intent.action==='preparation.create'){
        assert.equal(state.role,'operator','only the operator saves the draft');
        assert.deepEqual(state.intent.payload.origin_discussion,origin,'the discussion origin is retained');
        state.writes++;
        state.prep={id:prepId,revision_id:revisionId,buyer_id:target.id,workspace_id:workspace,project_id:project,version:1,
          revision_number:1,content:state.intent.payload,state:'editing',redacted:false,facts:[],source_references:[],blockers:[]};
      }else{
        assert.equal(state.role,'reviewer','only the reviewer records content review');
        assert.equal(state.intent.action,'preparation.review');
        assert.equal(state.intent.payload.revision_id,revisionId,'the review names the exact revision');
        state.reviews++;
        state.prep={...state.prep,state:'reviewed',version:2};
      }
      state.intent.state='applied';
      state.intent.receipt={intent_id:state.intent.id,resource_type:'lead_preparation',resource_id:state.prep.id,
        resource_version:state.prep.version,state:'applied',redacted:false};
      // The first apply loses its response: the UI must recover instead of resaving.
      if(state.writes===1&&state.reviews===0)return 'LOST_RESPONSE';
      return state.intent.receipt;
    }
    if(state.intent&&path.endsWith(`/${state.intent.id}/acknowledgements`)){
      state.intent.acknowledged_at=new Date().toISOString();return state.intent;
    }
    if(path.endsWith('/buyer-snapshots')){
      const filters=request.postDataJSON().filters,id=crypto.randomUUID();
      if(filters.review)assert.deepEqual(filters,{review:['awaiting_review']});
      // Each list honours the filter its card names, as the server does.
      const selected=filters.review?state.remaining:filters.owner_unassigned?dataset.filter(row=>!row.owner_membership_id):
        filters.unknown_fit?dataset.filter(row=>!row.fit):dataset;
      state.snapshots.set(id,[...selected]);
      return {id,total:selected.length,expires_at:'2033-01-01T00:00:00Z',result_limit_reached:false};
    }
    if(path.endsWith('/buyers')&&url.searchParams.has('snapshot_id')){
      const id=url.searchParams.get('snapshot_id'),offset=Number(url.searchParams.get('offset')),limit=Number(url.searchParams.get('limit'));
      state.pageReads++;
      const rows=state.snapshots.get(id);
      return {items:rows.slice(offset,offset+limit),total:rows.length,snapshot_id:id,offset,limit};
    }
    const buyerPath=/\/buyers\/([0-9a-f-]{36})$/.exec(path);
    if(buyerPath&&request.method()==='PATCH'){
      const row=dataset.find(item=>item.id===buyerPath[1]);
      if(!row)return undefined;
      const patch=request.postDataJSON();
      if('owner_membership_id' in patch)row.owner_membership_id=patch.owner_membership_id;
      if('note' in patch)row.note=patch.note;
      row.version+=1;
      return row;
    }
    if(buyerPath)return dataset.find(item=>item.id===buyerPath[1]);
    if(path.endsWith('/buyer-reviews')){
      const {selection}=request.postDataJSON();
      if(state.blockReview)return {updated:0,unchanged:0,blocked:1,conflicts:0,results:[]};
      const index=state.remaining.findIndex(item=>item.id===selection.buyers[0].id);
      assert.ok(index>=0,'review names a row still in the queue');
      state.remaining.splice(index,1);
      return {updated:1,unchanged:0,blocked:0,conflicts:0,results:[]};
    }
    return undefined;
  }

  const contextRoute={request:{method:()=>'GET',headers:()=>({}),postDataJSON:()=>({})},url:new URL('about:blank')};
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    contextRoute.request=request;contextRoute.url=url;
    try{
      if(![fixtureOrigin,'http://127.0.0.1:8000'].includes(url.origin))return await route.abort();
      if(path.startsWith('/v1/')){
        const snapshotPage=path.endsWith('/buyers')&&url.searchParams.has('snapshot_id');
        if(snapshotPage&&state.failPage){
          state.failPage=false;
          return await route.fulfill({status:404,json:failure(404,'NOT_FOUND','buyer snapshot expired')});
        }
        if(state.denyBuyer&&dataset.some(item=>path.endsWith(`/buyers/${item.id}`)))
          return await route.fulfill({status:403,json:failure(403,'PERMISSION_DENIED','Owned test record unavailable')});
        const data=await api();
        if(data==='LOST_RESPONSE')return await route.abort('failed');
        if(data===undefined)return await route.fulfill({status:404,json:failure(404,'NOT_FOUND','Owned test record unavailable')});
        return await route.fulfill({status:200,json:envelope(data)});
      }
      if(path.startsWith('/api/auth/')){
        const response=await auth.respond(new Request(url,{method:request.method(),headers:request.headers(),
          ...(['GET','HEAD'].includes(request.method())?{}:{body:request.postData()})}));
        return await route.fulfill({status:response.status,body:await response.text(),headers:Object.fromEntries(response.headers)});
      }
      if(path.startsWith('/_next/static/')||path.includes('.')&&!path.endsWith('.rsc')){
        try{return await route.fulfill({body:await readFile(safeStaticPath(staticRoot,path)),contentType:contentTypes[extname(path)]??'application/octet-stream'});}catch{}
      }
      const response=await built.fetch(new Request(url,{method:request.method(),headers:request.headers(),
        ...(['GET','HEAD'].includes(request.method())?{}:{body:request.postDataBuffer()})}),{waitUntil(){}});
      return await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    }catch(error){
      // A held request can be re-delivered after the scope changes; that duplicate is expected.
      if(!error.message.includes('already handled'))t.diagnostic(`route error ${path}: ${error.message}`);
      await route.abort().catch(()=>{});
    }
  });
  return {browser,page,state,origin,threadId,prepId,revisionId,auth,
    close:async()=>{await browser.close();}};
}

async function signIn(page,auth){
  await page.goto(opening);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.locator('#sign-in-email').fill(auth.email);
  await page.getByLabel('Password',{exact:true}).fill(auth.password);
  await page.getByRole('button',{name:'Sign in with email',exact:true}).click();
  await expect(page.getByRole('combobox',{name:'Project',exact:true})).toHaveValue(project);
}

test('the overview queue keeps one exact buyer through review, Studio and the return trip',{skip,timeout:240_000},async t=>{
  const app=await mount(t);
  const {page,state}=app;
  try{
    await signIn(page,app.auth);
    const card=page.locator('[data-work-queue-kind="awaiting_review"]');
    await expect(card.locator('output')).toHaveText('24',{timeout:12_000});
    await card.getByRole('button').click();
    const list=page.locator('.overview-review');
    await expect(list.getByRole('alert')).toContainText('Snapshot expired');
    await list.getByRole('button',{name:'Retry',exact:true}).click();

    await list.getByRole('button',{name:'Next page'}).press('Enter');
    const row=list.getByRole('button',{name:'Northwind buyer23.example.test',exact:true});
    await expect(list.getByRole('button',{name:/Northwind buyer/})).toHaveCount(2);
    await row.press('Enter');
    const dossier=list.getByRole('dialog');
    await expect(dossier.getByText('Domain: buyer23.example.test',{exact:true})).toBeVisible();
    const bookmark=page.url();
    assert.match(bookmark,/position=22/,'the chosen row keeps its queue position');

    await page.goBack();
    await expect(row).toBeFocused();
    await row.click();
    await expect(dossier).toBeVisible();
    await page.reload();
    await expect(dossier.getByRole('heading',{name:'Northwind'})).toBeFocused();

    const note=dossier.getByLabel('Buyer note');
    await note.fill('held note');
    page.once('dialog',dialog=>dialog.dismiss());
    await list.getByRole('button',{name:'Northwind buyer24.example.test',exact:true}).click();
    await expect(note).toHaveValue('held note');
    await note.fill('');

    // Move inside the dossier without losing the queue position or the focus target.
    await dossier.getByRole('button',{name:'Next buyer',exact:true}).click();
    await expect(dossier).toContainText('buyer24.example.test');
    assert.equal(new URL(page.url()).searchParams.get('position'),'23');
    await dossier.getByRole('button',{name:'Previous buyer',exact:true}).click();
    await expect(dossier).toContainText('buyer23.example.test');
    assert.equal(new URL(page.url()).searchParams.get('position'),'22');

    await dossier.getByRole('button',{name:'Discuss in Studio'}).click();
    await expect(page).toHaveURL(/discussions\/new\/prospect\/.*return_position=22/);
    await page.getByRole('button',{name:'Show context panel',exact:true}).click();
    const context=page.locator('.conversation-context-scope');
    await context.getByRole('button',{name:'Northwind · Revision 1',exact:true}).click();
    await expect(page.getByRole('dialog').getByText('Domain: buyer23.example.test',{exact:true})).toBeVisible();
    await page.goBack();
    await page.getByRole('button',{name:'Back to review queue'}).click();
    await expect(dossier.getByText('Domain: buyer23.example.test',{exact:true})).toBeVisible();

    await dossier.getByLabel('Individual review reason').fill('Checked public evidence');
    state.blockReview=true;
    await dossier.getByRole('button',{name:'Save review and next'}).click();
    await expect(dossier.getByRole('alert')).toContainText('blocked or conflicted');
    await expect(card.locator('output')).toHaveText('24','a refused review changes nothing');
    state.blockReview=false;
    await dossier.getByRole('button',{name:'Save review and next'}).click();
    const next=list.getByRole('button',{name:'Northwind buyer24.example.test',exact:true});
    await expect(next).toBeFocused();
    await expect(card.locator('output')).toHaveText('23');
    await page.goto(bookmark);
    await expect(next).toBeFocused();

    state.denyBuyer=true;
    await next.click();
    await expect(dossier.getByRole('alert')).toBeVisible();
    await dossier.getByRole('button',{name:'Close details'}).click();
    await expect(next).toBeFocused();
    state.denyBuyer=false;

    state.role='viewer';state.locale='zh-HK';
    await page.setViewportSize({width:390,height:844});
    await page.reload();
    await next.tap();
    await expect(page.locator('html')).toHaveAttribute('lang','zh-HK');
    const modal=page.locator('dialog:modal');
    await expect(modal.getByRole('button',{name:'關閉詳情',exact:true})).toBeVisible();
    await expect(modal).toContainText('buyer24.example.test');
    await expect(modal.getByRole('textbox')).toHaveCount(0);
    assert.equal(await dossier.evaluate(element=>element.getBoundingClientRect().width),390);
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog:modal')).toHaveCount(0);
    await expect(next).toBeFocused();
  }finally{await app.close();}
});

test('a crafted buyer bookmark is canonicalized without scanning the queue',{skip,timeout:240_000},async t=>{
  // Nine pages, so the old locate-by-id loop would read every uncovered page.
  const rows=Array.from({length:120},(_,index)=>buyerRow(index+1));
  const app=await mount(t,rows);
  const {page,state}=app;
  try{
    await signIn(page,app.auth);
    state.failPage=false; // the expired snapshot belongs to the first case
    await page.goto(`${opening}&review=awaiting_review&offset=12&position=22&buyer=not-a-buyer`);
    const list=page.locator('.overview-review');
    const row=list.getByRole('button',{name:'Buyer 23 buyer23.example.test',exact:true});
    await expect(row).toBeVisible();
    await expect(list.getByRole('dialog')).toHaveCount(0,'an unusable id never opens a dossier');
    await expect.poll(()=>new URL(page.url()).searchParams.has('buyer')).toBe(false);
    assert.equal(new URL(page.url()).searchParams.get('position'),'22','the row position survives');
    await expect(row).toBeFocused();
    // One page read serves the row. Locating an impossible id would scan the other eight pages.
    assert.ok(state.pageReads<=2,`expected at most two snapshot page reads, saw ${state.pageReads}`);
  }finally{await app.close();}
});

test('the unassigned and unknown fit cards open their own list and follow membership',{skip,timeout:240_000},async t=>{
  const app=await mount(t);
  const {page}=app;
  try{
    await signIn(page,app.auth);
    await page.locator('[data-work-queue-kind="awaiting_review"] button').click();
    await expect(page.locator('.overview-review').getByRole('alert')).toContainText('Snapshot expired');
    const unassignedCard=page.locator('[data-work-queue-kind="unassigned"]');
    await expect(unassignedCard.locator('output')).toHaveText('24',{timeout:12_000});
    await unassignedCard.getByRole('button').click();
    const list=page.getByRole('region',{name:'Unassigned prospects',exact:true});
    const first=list.getByRole('button',{name:'Buyer 01 buyer1.example.test',exact:true});
    await expect(first).toBeVisible();
    await first.click();
    const dossier=list.getByRole('dialog');
    await expect(dossier).toContainText('Owner membership: Unassigned');

    await dossier.getByRole('button',{name:'Discuss in Studio',exact:true}).click();
    await expect(page).toHaveURL(/return_review=unassigned/, 'the handoff names this list');
    await page.getByRole('button',{name:'Back to review queue'}).click();
    await expect(list.getByRole('dialog')).toContainText('buyer1.example.test');

    await list.getByRole('dialog').getByRole('button',{name:'Assign to me',exact:true}).click();
    await expect(first).toHaveCount(0,'an assigned buyer leaves the unassigned list');
    await expect(unassignedCard.locator('output')).toHaveText('23');
    await expect(list.getByRole('dialog')).toHaveCount(0);

    const unknownCard=page.locator('[data-work-queue-kind="unknown_fit"]');
    await expect(unknownCard.locator('output')).toHaveText('24');
    await unknownCard.getByRole('button').click();
    const fitList=page.getByRole('region',{name:'Unknown fit',exact:true});
    const unassessed=fitList.getByRole('button',{name:'Buyer 02 buyer2.example.test',exact:true});
    await expect(unassessed).toBeVisible();
    await unassessed.click();
    await expect(fitList.getByRole('dialog')).toContainText('buyer2.example.test');
    await fitList.getByRole('dialog').getByRole('button',{name:'Discuss in Studio',exact:true}).click();
    await expect(page).toHaveURL(/return_review=unknown_fit/);
    // Research finishes while the operator is in Studio. Returning must take a new snapshot.
    const assessed=app.state.remaining.find(row=>row.id===buyers[1].id);
    assessed.fit={verdict:'match'};
    await page.getByRole('button',{name:'Back to review queue'}).click();
    await expect(unknownCard.locator('output')).toHaveText('23');
    await expect(fitList.locator('.review-pagination span')).toHaveText('1–12 / 23');
    await expect(fitList.getByRole('button',{name:'Buyer 03 buyer3.example.test',exact:true})).toBeFocused();
    await expect(unassessed).toHaveCount(0);
    await expect(fitList.getByRole('dialog')).toHaveCount(0);
  }finally{await app.close();}
});

test('one preparation revision is saved, reviewed and read again by its three roles',{skip,timeout:240_000},async t=>{
  const app=await mount(t);
  const {page,state,origin,threadId}=app;
  const panel=page.locator('#outreach-preparations');
  const outreach=`/app/outreach?${new URLSearchParams({workspace,project,buyer:target.id,discussion:threadId,
    discussion_version:'3',return_buyer:target.id,return_position:'22'})}#outreach-preparations`;
  try{
    await signIn(page,app.auth);
    state.role='operator';
    await expect(page.getByRole('combobox',{name:'Project',exact:true})).toHaveValue(project);
    await page.goto(outreach);
    await panel.getByRole('button',{name:'Draft a preparation from this discussion'}).click();
    await panel.getByLabel('Preparation subject').fill('Fixture scope');
    await panel.getByLabel('Preparation body').fill('When can the trial begin?');
    await panel.getByRole('button',{name:'Save to outreach preparations'}).click();
    // The lost response leaves the original operation pending; recovery must not resave.
    await panel.getByRole('button',{name:'Read original operation'}).click();
    await expect(panel.getByLabel('Preparation body')).toHaveValue('When can the trial begin?');
    assert.equal(state.writes,1,'the interrupted save created exactly one preparation');
    const pinned=await panel.getByRole('link',{name:'Open this preparation revision'}).getAttribute('href');
    assert.equal(new URL(pinned,fixtureOrigin).searchParams.get('revision'),app.revisionId);
    assert.deepEqual(JSON.parse(JSON.stringify(state.prep.content.origin_discussion)),origin);
    await panel.getByRole('link',{name:'Back to review queue'}).click();
    await expect(page.getByRole('dialog')).toContainText(target.normalized_domain);

    state.role='reviewer';
    await page.goto(pinned);
    await expect(panel.getByRole('heading',{name:'Preparation revision 1',exact:true})).toBeVisible();
    await panel.getByRole('link',{name:'Open current preparation'}).click();
    await panel.getByLabel('Content review reason').fill('Verified trial wording');
    await panel.getByLabel('I reviewed this exact preparation content.').check();
    await panel.getByRole('button',{name:'Mark content reviewed'}).click();
    await expect(panel.getByText('Preparation state: reviewed',{exact:true})).toBeVisible();
    assert.equal(state.reviews,1);
    await panel.getByRole('link',{name:'Back to review queue'}).click();
    await expect(page.getByRole('dialog')).toContainText(target.normalized_domain);

    state.role='viewer';
    await page.goto(pinned);
    await expect(panel.getByText('When can the trial begin?',{exact:true})).toBeVisible();
    await panel.getByRole('link',{name:'Open current preparation'}).click();
    await expect(panel.getByLabel('Preparation body')).toHaveAttribute('readonly','');
    await expect(panel.getByRole('button',{name:'Mark content reviewed'})).toHaveCount(0);
    await panel.getByRole('link',{name:'Back to review queue'}).click();
    await expect(page.getByRole('dialog')).toContainText(target.normalized_domain);

    state.locale='zh-HK';
    await page.goto(pinned);
    await panel.getByRole('link',{name:'返回待審核佇列',exact:true}).tap();
    const returned=page.getByRole('dialog');
    await expect(returned).toContainText('buyer23.example.test');
    assert.equal(new URL(page.url()).searchParams.get('buyer'),target.id,'the return trip reopens the same buyer');
    await returned.getByRole('button',{name:'關閉詳情',exact:true}).tap();
    await expect(page.locator('.review-rows button:focus')).toContainText('buyer23.example.test','closing restores the row');

    let release,started;
    const hold=new Promise(resolve=>{release=resolve;}),startedPromise=new Promise(resolve=>{started=resolve;});
    await page.route('**/buyers?*snapshot_id=*',async route=>{started();await hold;await route.fallback().catch(()=>{});},{times:1});
    try{
      await page.locator('.overview-review').getByRole('button',{name:'上一頁',exact:true}).click();
      await startedPromise;
      await page.getByRole('combobox',{name:'專案',exact:true}).selectOption(other);
      await expect(page).toHaveURL(new RegExp(`project=${other}`));
    }finally{release();}
    await expect(page.locator('.overview-review')).toHaveCount(0);
    const params=new URL(page.url()).searchParams;
    for(const key of ['review','position','offset','buyer','return_buyer','return_position'])
      assert.equal(params.has(key),false,`${key} is cleared`);
  }finally{await app.close();}
});
