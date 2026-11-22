import {expect,test} from '@playwright/test';
import {resetLead} from './fixtures/lead-workflow';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const scope=`workspace=${workspace}&project=${project}`;
const api=`http://127.0.0.1:8000/v1/workspaces/${workspace}/projects/${project}/outcomes`;
const buyerA='e2000000-0000-4000-8000-000000000001';
const buyerB='e2000000-0000-4000-8000-000000000002';
const labelA='Buyer Fixture 01',labelB='Buyer Fixture 02';

test.use({viewport:{width:390,height:844},timezoneId:'UTC'});

test('outcome drafts, corrections and retry keys stay with the buyer',async({page,request})=>{
  test.setTimeout(100_000);
  await resetLead(request);
  const sample=crypto.randomUUID();
  const meeting=`Meeting with Buyer Fixture 01 on its terms ${sample}`;
  const reply=`Reply received from Buyer Fixture 02 ${sample}`;
  const time=new Date(Date.now()-3_600_000).toISOString().slice(0,16);
  const writes:{key:string|undefined;body:Record<string,unknown>}[]=[];
  let release!:()=>void,reportCommit!:(id:string)=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const committed=new Promise<string>(resolve=>{reportCommit=resolve;});
  await page.route('**/projects/*/outcomes',async route=>{
    const req=route.request();
    if(req.method()!=='POST')return route.continue();
    writes.push({key:req.headers()['idempotency-key'],body:req.postDataJSON()});
    if(writes.length>1)return route.continue();
    const saved=await route.fetch();
    expect(saved.status()).toBe(201);
    reportCommit((await saved.json()).data.id);
    await held;
    await route.fulfill({status:503,json:{code:'TEMPORARY_UNAVAILABLE',message:'Fixture lost the save response',retryable:true}});
  });
  await signInWorkbench(page,true,'reviewer',`/app/results?${scope}`);
  const outcomes=page.getByRole('region',{name:'Manual outcomes',exact:true});
  const log=(name:string)=>page.locator('.live-buyer-row').filter({hasText:name}).getByRole('button',{name:'Log outcome',exact:true});
  const stage=outcomes.getByRole('combobox',{name:'Outcome stage',exact:true});
  const when=outcomes.getByLabel('Occurred at',{exact:true});
  const notes=outcomes.getByRole('textbox',{name:'Outcome notes',exact:true});
  const save=outcomes.getByRole('button',{name:'Record manual outcome',exact:true});
  await expect(notes).toBeDisabled();
  await log(labelA).click();
  await expect(stage).toBeFocused();
  await stage.selectOption('meeting');
  await when.fill(time);
  await notes.fill(meeting);
  await log(labelB).click();
  await expect(outcomes.getByText(`Selected buyer: ${labelB}`,{exact:true})).toBeVisible();
  await expect(notes).toBeEmpty();
  await expect(stage).toHaveValue('reply');
  await expect(when).not.toHaveValue(time);
  await notes.fill(reply);
  await log(labelA).click();
  await expect(notes).toHaveValue(meeting);
  await expect(stage).toHaveValue('meeting');
  await expect(when).toHaveValue(time);
  expect(writes).toHaveLength(0);

  await save.click();
  const originalId=await committed;
  try{
    await expect(log(labelB)).toBeDisabled();
    await expect(notes).toBeDisabled();
    await expect(outcomes.getByText(`Selected buyer: ${labelA}`,{exact:true})).toBeVisible();
  }finally{release();}
  await expect(outcomes.getByRole('alert')).toBeVisible();
  await expect(notes).toHaveValue(meeting);
  await log(labelB).click();
  await expect(notes).toHaveValue(reply);
  const posted=()=>page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/outcomes'));
  const savedB=posted();
  await save.click();
  const second=await savedB;
  expect(second.status()).toBe(201);
  expect((await second.json()).data).toMatchObject({buyer_id:buyerB,stage:'reply',notes:reply});
  await expect(notes).toBeEmpty();

  await log(labelA).click();
  await expect(notes).toHaveValue(meeting);
  const restored=posted();
  await save.click();
  const retry=await restored;
  expect(retry.status()).toBe(201);
  expect((await retry.json()).data).toMatchObject({id:originalId,buyer_id:buyerA,notes:meeting});
  expect(writes).toHaveLength(3);
  expect(writes[0].key).toBeTruthy();
  expect(writes[1].key).not.toBe(writes[0].key);
  expect(writes[2]).toEqual(writes[0]);
  expect(writes[0].body).toMatchObject({buyer_id:buyerA,stage:'meeting',occurred_at:`${time}:00.000Z`,notes:meeting});
  await expect(notes).toBeEmpty();

  await log(labelB).click();
  await notes.fill('Unsaved second outcome for Buyer Fixture 02');
  const original=outcomes.locator('.activity').filter({hasText:meeting});
  await expect(original).toHaveCount(1);
  await original.getByRole('button',{name:'Correct event',exact:true}).click();
  await expect(notes).toHaveValue(meeting);
  await notes.fill('Correction under the original meeting');
  const reason=outcomes.getByLabel('Correction reason',{exact:true});
  await reason.fill('Checked with the meeting owner');
  await outcomes.getByRole('button',{name:'Cancel correction',exact:true}).click();
  await expect(notes).toHaveValue('Unsaved second outcome for Buyer Fixture 02');
  await original.getByRole('button',{name:'Correct event',exact:true}).click();
  await expect(reason).toBeEmpty();
  await reason.fill('Exact fixture correction for the original buyer');
  const corrected=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith(`/outcomes/${originalId}/corrections`));
  await outcomes.getByRole('button',{name:'Append correction',exact:true}).click();
  const correction=await corrected;
  expect(correction.status()).toBe(201);
  expect((await correction.json()).data).toMatchObject({buyer_id:buyerA,supersedes_id:originalId});
  await expect(notes).toHaveValue('Unsaved second outcome for Buyer Fixture 02');
  const history=await request.get(api,{params:{limit:100},headers:{Authorization:'Bearer fixture-reviewer'}});
  expect(history.status()).toBe(200);
  const rows=(await history.json()).data.items.filter((row:{notes:string})=>row.notes.includes(sample));
  expect(rows.map((row:{buyer_id:string})=>row.buyer_id).sort()).toEqual([buyerA,buyerA,buyerB]);
});

test('viewers can read outcomes without write controls',async({page,request})=>{
  test.setTimeout(75_000);
  await resetLead(request);
  await signInWorkbench(page,true,'viewer',`/app/results?${scope}`);
  await expect(page.locator('.live-buyer-row').filter({hasText:labelA})).toBeVisible();
  const outcomes=page.getByRole('region',{name:'Manual outcomes',exact:true});
  await expect(outcomes).toBeVisible();
  await expect(outcomes.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Log outcome',exact:true})).toHaveCount(0);
});
