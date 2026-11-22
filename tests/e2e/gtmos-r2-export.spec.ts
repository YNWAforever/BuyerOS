import {expect,test,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {resetLead} from './fixtures/lead-workflow';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const prospectUrl=`/app/discover?workspace=${workspace}&project=${project}`;
const api=`http://127.0.0.1:8000/v1/workspaces/${workspace}`;
const buyerOne='e2000000-0000-4000-8000-000000000001';
const buyerThree='e2000000-0000-4000-8000-000000000003';
const draftId='ec000000-0000-4000-8000-000000000002';
const exportFor=(page:Page)=>page.getByRole('region',{name:'Authorized export',exact:true});
const exportResponse=(page:Page)=>page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/exports'));
const exportId=(page:Page)=>new URL(page.url()).searchParams.get('export');

test.use({viewport:{width:390,height:844}});

test('only the export prepared for the current selection and contact setting can download',async({page,request})=>{
  test.setTimeout(75_000);
  await resetLead(request);
  await signInWorkbench(page,true,'reviewer',prospectUrl);
  const one=page.getByRole('checkbox',{name:'Select Buyer Fixture 01',exact:true});
  const three=page.getByRole('checkbox',{name:'Select Buyer Fixture 03',exact:true});
  const panel=exportFor(page);
  const contacts=panel.getByRole('checkbox',{name:'Include eligible contact data',exact:true});
  const prepare=panel.getByRole('button',{name:'Prepare export',exact:true});
  const download=panel.getByRole('button',{name:'Download CSV',exact:true});
  const reads:string[]=[];
  page.on('request',req=>{if(/\/exports\/[^/]+\/content$/.test(req.url()))reads.push(req.url());});
  await one.check();
  await three.check();
  await contacts.check();
  const first=exportResponse(page);
  await prepare.click();
  const original=await first;
  expect(original.status()).toBe(202);
  const {data:oldJob}=await original.json();
  expect(oldJob.requested_record_count).toBe(2);
  expect(original.request().postDataJSON()).toMatchObject({include_contact_data:true,purpose:'export_contacts',selection:{kind:'explicit',buyers:[{id:buyerOne},{id:buyerThree}]}});
  const contactFile=await request.get(`${api}/exports/${oldJob.id}/content`,{headers:{Authorization:'Bearer fixture-reviewer'}});
  expect(contactFile.status()).toBe(200);
  expect(await contactFile.text()).toContain('recipient@fixture.example.test');
  await expect(download).toBeEnabled();

  await one.uncheck();
  await expect(download).toHaveCount(0);
  await expect(panel.getByText('Prepare an export for the current selection and options.',{exact:true})).toBeVisible();
  await contacts.uncheck();
  await expect(panel.getByText('Selected scope: 1',{exact:true})).toBeVisible();
  await expect(panel.getByText('Company-only CSV',{exact:true})).toBeVisible();
  await expect(download).toHaveCount(0);
  expect(reads).toEqual([]);

  const replacement=exportResponse(page);
  await prepare.click();
  const newResponse=await replacement;
  expect(newResponse.status()).toBe(202);
  const {data:newJob}=await newResponse.json();
  expect(newJob.id).not.toBe(oldJob.id);
  expect(newResponse.request().postDataJSON()).toMatchObject({include_contact_data:false,purpose:'export_accounts',selection:{kind:'explicit',buyers:[{id:buyerThree}]}});
  const downloaded=page.waitForEvent('download');
  await download.click();
  const file=await downloaded;
  const csv=await readFile((await file.path())!,'utf8');
  expect(csv).toContain('Buyer Fixture 03');
  expect(csv).not.toMatch(/Buyer Fixture 01|contact_value|recipient@fixture\.example\.test/);
  expect(file.suggestedFilename()).toBe(`buyeros-export-${newJob.id}.csv`);
  expect(reads.map(url=>url.split('/').slice(-2)[0])).toEqual([newJob.id]);

  await page.goto(`${prospectUrl}&export=${oldJob.id}`);
  await three.check();
  await expect(panel.getByText('The linked export was prepared separately. Prepare an export for the current settings.',{exact:true})).toBeVisible();
  await expect(download).toHaveCount(0);
  await expect(prepare).toBeEnabled();
});

test('late preparation and content responses cannot release a superseded export',async({page,request})=>{
  test.setTimeout(75_000);
  await resetLead(request);
  await signInWorkbench(page,true,'reviewer',prospectUrl);
  await page.getByRole('checkbox',{name:'Select Buyer Fixture 01',exact:true}).check();
  const panel=exportFor(page);
  const contacts=panel.getByRole('checkbox',{name:'Include eligible contact data',exact:true});
  const prepare=panel.getByRole('button',{name:'Prepare export',exact:true});
  const download=panel.getByRole('button',{name:'Download CSV',exact:true});
  const heldCreate=`**/projects/${project}/exports`;
  let releasePrepare!:()=>void, reportPrepared!:()=>void;
  const release=new Promise<void>(resolve=>{releasePrepare=resolve;});
  const prepared=new Promise<void>(resolve=>{reportPrepared=resolve;});
  await page.route(heldCreate,async route=>{
    const response=await route.fetch();
    expect(response.status()).toBe(202);
    reportPrepared();
    await release;
    await route.fulfill({response});
  });
  try{
    await contacts.check();
    await prepare.click();
    await prepared;
    await contacts.uncheck();
    await expect(prepare).toBeDisabled();
  }finally{releasePrepare();}
  await expect(prepare).toBeEnabled();
  await page.unroute(heldCreate);
  await expect(download).toHaveCount(0);
  expect(exportId(page)).toBeNull();

  const next=exportResponse(page);
  await prepare.click();
  const response=await next;
  expect(response.status()).toBe(202);
  const {data:job}=await response.json();
  const heldContent=`**/exports/${job.id}/content`;
  let releaseContent!:()=>void, reportContent!:()=>void;
  const releaseRead=new Promise<void>(resolve=>{releaseContent=resolve;});
  const read=new Promise<void>(resolve=>{reportContent=resolve;});
  await page.route(heldContent,async route=>{
    const content=await route.fetch();
    expect(content.status()).toBe(200);
    reportContent();
    await releaseRead;
    await route.fulfill({response:content});
  });
  const downloads:string[]=[];
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  try{
    await download.click();
    await read;
    await contacts.check();
    await expect(download).toHaveCount(0);
  }finally{releaseContent();}
  await expect(prepare).toBeEnabled();
  await expect(panel.getByText('Download requested after current authorization.',{exact:true})).toHaveCount(0);
  const fresh=exportResponse(page);
  await prepare.click();
  expect((await fresh).status()).toBe(202);
  await expect(download).toBeEnabled();
  expect(downloads).toEqual([]);
});

test('approved copy controls follow the selected format for the exact revision',async({page,request})=>{
  test.setTimeout(75_000);
  await resetLead(request);
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:'http://localhost:5173'});
  await signInWorkbench(page,true,'reviewer',`/app/outreach?workspace=${workspace}&project=${project}&draft=${draftId}`);
  const requestReview=page.getByRole('button',{name:'Request exact review',exact:true});
  const panel=exportFor(page);
  await expect(requestReview.or(panel)).toBeVisible();
  if(await requestReview.isVisible()){
    await requestReview.click();
    await page.getByRole('checkbox',{name:/I confirm the exact recipient/}).check();
    await page.getByRole('button',{name:'Approve exact revision',exact:true}).click();
  }
  const format=panel.getByRole('combobox',{name:'Draft copy format',exact:true});
  const prepare=panel.getByRole('button',{name:'Prepare approved copy',exact:true});
  await format.selectOption('clipboard');
  const clipboard=exportResponse(page);
  await prepare.click();
  expect((await clipboard).status()).toBe(202);
  await panel.getByRole('button',{name:'Copy to clipboard',exact:true}).click();
  await expect(panel.getByText('Content copied after current authorization.',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toContain('recipient@fixture.example.test');
  await format.selectOption('text');
  await expect(panel.getByRole('button',{name:'Copy to clipboard',exact:true})).toHaveCount(0);
  await expect(panel.getByRole('button',{name:'Download text',exact:true})).toHaveCount(0);
  const text=exportResponse(page);
  await prepare.click();
  expect((await text).status()).toBe(202);
  const downloaded=page.waitForEvent('download');
  await panel.getByRole('button',{name:'Download text',exact:true}).click();
  expect(await readFile((await (await downloaded).path())!,'utf8')).toContain('recipient@fixture.example.test');
});
