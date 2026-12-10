import {expect,test,type APIRequestContext,type Page} from '@playwright/test';
import {resetLead} from './fixtures/lead-workflow';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const api=`http://127.0.0.1:8000/v1/workspaces/${workspace}`;
const projectApi=`${api}/projects/${project}`;
const scope=`workspace=${workspace}&project=${project}`;
const owner='e0000000-0000-4000-8000-000000000005';
const runOne='e9710000-0000-4000-8000-000000000001';
const runTwo='e9710000-0000-4000-8000-000000000002';
const buyerId=(index:number)=>`e2000000-0000-4000-8000-${index.toString(16).padStart(12,'0')}`;
const admin={Authorization:'Bearer fixture-admin'};
const reviewer={Authorization:'Bearer fixture-reviewer'};
const writeHeaders=(actor=reviewer)=>({...actor,'Idempotency-Key':crypto.randomUUID()});
const resultsFor=(page:Page)=>page.getByRole('region',{name:'Buyer results',exact:true});
const controlsFor=(page:Page)=>page.getByRole('region',{name:'Buyer lists and saved filters',exact:true});
const snapshotResponse=(page:Page)=>page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/buyer-snapshots'));

async function setOwner(request:APIRequestContext,id:string,member:string|null){
  const current=await request.get(`${api}/buyers/${id}`,{headers:admin});
  expect(current.status(),await current.text()).toBe(200);
  const {version}=(await current.json()).data;
  const response=await request.post(`${projectApi}/buyer-owner-assignments`,{headers:writeHeaders(admin),
    data:{selection:{kind:'explicit',buyers:[{id,version}]},owner_membership_id:member,reason:'Isolated filter preset fixture'}});
  expect(response.status(),await response.text()).toBe(200);
  expect((await response.json()).data).toMatchObject({updated:1,blocked:0,conflicts:0});
  return version+1;
}

async function snapshotBuyers(request:APIRequestContext,id:string){
  const response=await request.get(`${projectApi}/buyers`,{params:{snapshot_id:id,limit:24},headers:reviewer});
  expect(response.status(),await response.text()).toBe(200);
  return (await response.json()).data.items.map((row:{id:string})=>row.id).sort();
}

test('a saved search restores the queue and invalidates the previous selection before readback',async({page,request})=>{
  test.setTimeout(75_000);
  await resetLead(request);
  await setOwner(request,buyerId(2),owner);
  try{
    await page.setViewportSize({width:390,height:844});
    const search='Buyer Fixture 0';
    const query=new URLSearchParams({workspace,project,q:search,queue:'unassigned',sort:'best_fit'});
    await signInWorkbench(page,true,'reviewer',`/app/discover?${query}`);
    const results=resultsFor(page),controls=controlsFor(page);
    const input=results.getByLabel('Search buyers',{exact:true});
    const queue=results.getByLabel('Work queue filter',{exact:true});
    const selectAll=results.getByRole('button',{name:'Select all filtered',exact:true});
    const saved=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/filter-presets'));
    const name=`Unassigned fixture ${crypto.randomUUID()}`;
    await expect(results.getByText('8 in snapshot',{exact:true})).toBeVisible();
    await controls.getByLabel('Preset name',{exact:true}).fill(name);
    await controls.getByRole('button',{name:'Save current filter',exact:true}).click();
    const savedResponse=await saved;
    expect(savedResponse.status()).toBe(201);
    const {data:preset}=await savedResponse.json();
    expect(preset.filters).toEqual({q:search,owner_unassigned:true});
    expect(preset.sort).toBe('best_fit');

    await queue.selectOption('unknown');
    await input.fill('Buyer Fixture 03');
    await results.getByRole('button',{name:'Apply filters',exact:true}).click();
    await expect(results.getByText('1 in snapshot',{exact:true})).toBeVisible();
    await selectAll.click();
    await expect(results.getByText('1 selected across this snapshot',{exact:true})).toBeVisible();
    await controls.getByLabel('Saved filter',{exact:true}).selectOption(preset.id);
    let release!:()=>void;
    const held=new Promise<void>(resolve=>{release=resolve;});
    await page.route('**/buyer-snapshots',async route=>{
      if(route.request().method()==='POST')await held;
      await route.continue();
    });
    const response=snapshotResponse(page);
    try{
      await controls.getByRole('button',{name:'Apply saved filter',exact:true}).click();
      await expect(input).toHaveValue(search);
      await expect(queue).toHaveValue('unassigned');
      await expect(results.getByLabel('Buyer sort',{exact:true})).toHaveValue('best_fit');
      await expect(selectAll).toHaveCount(0);
      await expect(results.locator('.live-buyer-row')).toHaveCount(0);
    }finally{release();}
    const restored=await response;
    expect(restored.status()).toBe(201);
    expect(restored.request().postDataJSON()).toMatchObject({filters:preset.filters,sort:preset.sort});
    const {data:snapshot}=await restored.json();
    const expected=[1,3,4,5,6,7,8,9].map(buyerId);
    expect(await snapshotBuyers(request,snapshot.id)).toEqual(expected);
    await expect(results.getByText('0 selected explicitly',{exact:true})).toBeVisible();
    await selectAll.click();
    await expect(results.getByText('8 selected across this snapshot',{exact:true})).toBeVisible();
    await page.reload();
    await expect(input).toHaveValue(search);
    await expect(queue).toHaveValue('unassigned');
    await expect(results.getByText('8 in snapshot',{exact:true})).toBeVisible();
  }finally{await setOwner(request,buyerId(2),null);}
});

test('existing API presets retain all criteria and cannot replace an active research run',async({page,request})=>{
  test.setTimeout(85_000);
  await resetLead(request);
  const buyerVersion=await setOwner(request,buyerId(1),owner);
  try{
    const list=await request.post(`${projectApi}/lists`,{headers:writeHeaders(),data:{name:`Fixture list ${crypto.randomUUID()}`}});
    expect(list.status(),await list.text()).toBe(201);
    const {data:shortlist}=await list.json();
    const membership=await request.post(`${api}/lists/${shortlist.id}/memberships`,{
      headers:{...writeHeaders(),'If-Match':`"${shortlist.version}"`},
      data:{selection:{kind:'explicit',buyers:[{id:buyerId(1),version:buyerVersion}]},operation:'add'},
    });
    expect(membership.status(),await membership.text()).toBe(200);
    expect((await membership.json()).data).toMatchObject({updated:1,blocked:0,conflicts:0});
    const save=async(name:string,filters:Record<string,unknown>)=>{
      const response=await request.post(`${projectApi}/filter-presets`,{headers:writeHeaders(),
        data:{name:`${name} ${crypto.randomUUID()}`,filters,sort:'name_asc'}});
      expect(response.status(),await response.text()).toBe(201);
      return (await response.json()).data;
    };
    const filters={q:'Buyer Fixture',fit:['match','needs_review'],review:['accepted','awaiting_review'],
      list_id:shortlist.id,owner_membership_id:owner,evidence_retrieved_after:'2024-01-01T00:00:00Z'};
    const existing=await save('Existing API preset',filters);
    const foreignRun=await save('Another run',{run_id:runTwo});
    const both=await save('Compound queue',{q:'Buyer Fixture 03',owner_unassigned:true,unknown_fit:true});
    await page.setViewportSize({width:390,height:844});
    await signInWorkbench(page,true,'reviewer',`/app/discover?${scope}&run_id=${runOne}`);
    const results=resultsFor(page),controls=controlsFor(page);
    const presets=controls.getByLabel('Saved filter',{exact:true});
    const apply=controls.getByRole('button',{name:'Apply saved filter',exact:true});
    const fit=results.getByLabel('Fit filter',{exact:true}),review=results.getByLabel('Review filter',{exact:true});
    await presets.selectOption(existing.id);
    const saved=snapshotResponse(page);
    await apply.click();
    const snapshot=await saved;
    expect(snapshot.status()).toBe(201);
    expect(snapshot.request().postDataJSON().filters).toEqual({...filters,run_id:runOne});
    expect(await snapshotBuyers(request,(await snapshot.json()).data.id)).toEqual([buyerId(1)]);
    await expect(fit.locator('option:checked')).toHaveText('Match · Needs review');
    await expect(review.locator('option:checked')).toHaveText('Accepted · Awaiting review');
    await expect(controls.getByLabel('Buyer list',{exact:true})).toHaveValue(shortlist.id);
    await expect(results.getByRole('group',{name:'Additional filters',exact:true})).toContainText(owner);
    await expect(page).toHaveURL(url=>url.searchParams.getAll('fit').join(',')==='match,needs_review');
    await expect(results.getByText('1 in snapshot',{exact:true})).toBeVisible();

    await presets.selectOption(foreignRun.id);
    await apply.click();
    await expect(controls.getByRole('alert')).toHaveText('Clear the current run filter before applying a filter for another run.');
    await expect(page).toHaveURL(url=>url.searchParams.get('run_id')===runOne);
    await expect(fit.locator('option:checked')).toHaveText('Match · Needs review');
    const reloaded=snapshotResponse(page);
    await page.reload();
    expect((await reloaded).request().postDataJSON().filters).toEqual({...filters,run_id:runOne});
    await expect(fit.locator('option:checked')).toHaveText('Match · Needs review');
    await expect(results.getByText('1 in snapshot',{exact:true})).toBeVisible();

    await results.getByRole('button',{name:'Clear run filter',exact:true}).click();
    await expect(page).toHaveURL(url=>!url.searchParams.has('run_id'));
    await expect(results.getByText('1 in snapshot',{exact:true})).toBeVisible();
    await presets.selectOption(both.id);
    const compound=snapshotResponse(page);
    await apply.click();
    const compoundResponse=await compound;
    expect(compoundResponse.status()).toBe(201);
    expect(compoundResponse.request().postDataJSON().filters).toEqual({q:'Buyer Fixture 03',owner_unassigned:true,unknown_fit:true});
    expect(await snapshotBuyers(request,(await compoundResponse.json()).data.id)).toEqual([buyerId(3)]);
    await expect(results.getByLabel('Work queue filter',{exact:true})).toHaveValue('unassigned_unknown');
    await expect(controls.getByLabel('Buyer list',{exact:true})).toHaveValue('');
    await expect(results.getByRole('group',{name:'Additional filters',exact:true})).toHaveCount(0);
  }finally{await setOwner(request,buyerId(1),null);}
});
