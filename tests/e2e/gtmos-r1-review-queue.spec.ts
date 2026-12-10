import {resolve} from 'node:path';
import {expect,test} from '@playwright/test';
import {runOwnedFixtureProcess} from './fixtures/owned-fixture-process';
import {project,workspace,signInWorkbench} from './fixtures/workbench-auth';
import {leadProject,resetLead} from './fixtures/lead-workflow';

const scope=`workspace=${workspace}&project=${project}`;
const opening=`/app/overview?${scope}&review=awaiting_review`;
const candidate='e2000000-0000-4000-8000-000000000002';
const pageRead=`**/projects/${project}/buyers?*snapshot_id=*`;

test('review recovery preserves notes, refreshes queue membership and discards a late project page',async({page,request})=>{
  test.setTimeout(100_000);
  await resetLead(request);
  await page.route(pageRead,route=>route.fulfill({status:404,json:{code:'NOT_FOUND',message:'buyer snapshot expired'}}),{times:1});
  await signInWorkbench(page,true,'reviewer',opening);
  const list=page.getByRole('region',{name:'Awaiting review',exact:true});
  await expect(list.getByRole('alert')).toContainText('Snapshot expired');
  const firstPage=()=>page.waitForResponse(response=>{
    const url=new URL(response.url());
    return response.ok()&&url.pathname.endsWith(`/projects/${project}/buyers`)&&url.searchParams.get('offset')==='0';
  });
  const recovered=firstPage();
  await list.getByRole('button',{name:'Retry',exact:true}).click();
  const queuePage=(await (await recovered).json()).data;
  const resultsSnapshot=page.waitForResponse(response=>response.ok()&&response.url().endsWith('/buyer-snapshots')&&
    response.request().postDataJSON().filters?.review?.includes('awaiting_review'));
  await list.getByRole('link',{name:'Open full Results'}).click();
  await expect(page.getByRole('combobox',{name:'Review filter',exact:true})).toHaveValue('awaiting_review');
  const resultsId=(await (await resultsSnapshot).json()).data.id;
  const result=await request.get(`http://127.0.0.1:8000/v1/workspaces/${workspace}/projects/${project}/buyers`,{
    headers:{Authorization:'Bearer fixture-reviewer'},params:{snapshot_id:resultsId,offset:0,limit:12},
  });
  expect(result.ok()).toBe(true);
  const resultsPage=(await result.json()).data;
  expect(queuePage.total).toBe(resultsPage.total);
  const ids=(items:{id:string}[])=>items.map(item=>item.id);
  expect(ids(queuePage.items)).toEqual(ids(resultsPage.items));
  await page.goBack();
  const row=list.getByRole('button',{name:'Buyer Fixture 02 fixture-02.example.test',exact:true});
  await row.click();
  const dossier=list.getByRole('dialog');
  const note=dossier.getByLabel('Buyer note');
  const original=await note.inputValue();
  await note.fill('Unsaved note stays with this buyer');
  page.once('dialog',dialog=>dialog.dismiss());
  await list.getByRole('button',{name:'Buyer Fixture 03 fixture-03.example.test',exact:true}).click();
  await expect(note).toHaveValue('Unsaved note stays with this buyer');
  await note.fill(original);
  const bookmarked=page.url();
  const count=page.locator('[data-work-queue-kind="awaiting_review"] output');
  const before=Number(await count.innerText());
  const reason=dossier.getByLabel('Individual review reason');
  await reason.fill('Fictional expired source needs clarification.');
  await dossier.getByLabel('Individual review status').selectOption('needs_information');
  await dossier.getByRole('button',{name:'Save review and next'}).click();
  const next=list.getByRole('button',{name:'Buyer Fixture 03 fixture-03.example.test',exact:true});
  await expect(next).toBeFocused();
  await expect(count).toHaveText(String(before-1));
  await expect(row).toHaveCount(0);
  await page.goto(bookmarked);
  await expect(next).toBeFocused();
  await expect(page).not.toHaveURL(new RegExp(candidate));
  let release!:()=>void,started!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;}),pending=new Promise<void>(resolve=>{started=resolve;});
  await page.route(pageRead,async route=>{
    const response=await route.fetch();started();await hold;await route.fulfill({response}).catch(()=>{});
  });
  try{
    await list.getByRole('button',{name:'Next page'}).click();
    await pending;
    await page.getByRole('combobox',{name:'Project',exact:true}).selectOption(leadProject);
    await expect(page).toHaveURL(new RegExp(`project=${leadProject}`));
  }finally{release();}
  await expect(list).toHaveCount(0);
  const params=new URL(page.url()).searchParams;
  for(const key of ['review','position','offset','buyer','return_position','return_buyer','return_review'])expect(params.has(key)).toBe(false);
});

const firstBuyer='e2000000-0000-4000-8000-000000000001';
const reviewer={Authorization:'Bearer fixture-reviewer'};
const buyerEndpoint=`http://127.0.0.1:8000/v1/workspaces/${workspace}/buyers/${firstBuyer}`;

test('both extra lists open in the panel and an assignment clears only the unassigned row',async({page,request})=>{
  test.setTimeout(120_000);
  await resetLead(request);
  await signInWorkbench(page,true,'reviewer',`/app/overview?${scope}`);
  const unassignedCard=page.locator('[data-work-queue-kind="unassigned"]');
  const unknownCard=page.locator('[data-work-queue-kind="unknown_fit"]');
  // Earlier R1 cases share this fixture, so read the counts instead of assuming them.
  await expect(unassignedCard.locator('output')).toHaveText(/^\d+$/);
  const unassignedBefore=Number(await unassignedCard.locator('output').innerText());
  await unassignedCard.getByRole('button',{name:'Open',exact:true}).click();
  const list=page.getByRole('region',{name:'Unassigned prospects',exact:true});
  await expect(list.locator('.review-pagination span')).toHaveText(`1–12 / ${unassignedBefore}`);
  await list.getByRole('button',{name:'Buyer Fixture 01 fixture-01.example.test',exact:true}).click();
  const dossier=list.getByRole('dialog');
  await expect(dossier).toContainText('Owner membership: Unassigned');
  const [assignment]=await Promise.all([
    page.waitForResponse(response=>new URL(response.url()).pathname===new URL(buyerEndpoint).pathname&&response.request().method()==='PATCH'),
    dossier.getByRole('button',{name:'Assign to me',exact:true}).click(),
  ]);
  expect(assignment.ok()).toBe(true);
  const updated=(await assignment.json()).data;
  try{
    await expect(dossier).toHaveCount(0);
    await expect(list.locator('.review-pagination span')).toHaveText(`1–12 / ${unassignedBefore-1}`);
    await expect(unassignedCard.locator('output')).toHaveText(String(unassignedBefore-1));
    await expect(list.getByRole('button',{name:'Buyer Fixture 01 fixture-01.example.test',exact:true})).toHaveCount(0);
  }finally{
    // The workbench fixture is shared, so restore the buyer this case assigned.
    const restored=await request.patch(buyerEndpoint,{headers:{...reviewer,'Idempotency-Key':crypto.randomUUID(),'If-Match':`"${updated.version}"`},
      data:{owner_membership_id:null}});
    expect(restored.ok(),await restored.text()).toBe(true);
  }

  await expect(unknownCard.locator('output')).toHaveText(/^\d+$/);
  const unknownBefore=Number(await unknownCard.locator('output').innerText());
  await unknownCard.getByRole('button',{name:'Open',exact:true}).click();
  const fitList=page.getByRole('region',{name:'Unknown fit',exact:true});
  await expect(fitList.locator('.review-pagination span')).toHaveText(`1–12 / ${unknownBefore}`);
  const unassessed=fitList.getByRole('button',{name:'Buyer Fixture 03 fixture-03.example.test',exact:true});
  await unassessed.click();
  const fitDossier=fitList.getByRole('dialog');
  await expect(fitDossier).toContainText('fixture-03.example.test');
  await fitDossier.getByRole('button',{name:'Discuss in Studio',exact:true}).click();
  await expect(page).toHaveURL(/return_review=unknown_fit/);
  await page.getByRole('button',{name:'Back to review queue'}).click();
  await expect(fitList.getByRole('dialog')).toContainText('fixture-03.example.test');
});

test('research assessed during Studio removes only the original buyer from Unknown fit',async({page})=>{
  test.setTimeout(180_000);
  const cwd=resolve('services/worker');
  const python=resolve(cwd,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
  async function fixture(...args:string[]){
    const result=await runOwnedFixtureProcess(python,['-m','tests.fixtures.review_queue_fit',...args],{cwd,timeout:60_000});
    return JSON.parse(result.stdout.trim());
  }
  const seeded=await fixture('seed');
  await signInWorkbench(page,false,'access',`/app/overview?workspace=${workspace}&project=${seeded.project}`);
  await expect(page.getByRole('combobox',{name:'Project',exact:true})).toHaveValue(seeded.project);
  const card=page.locator('[data-work-queue-kind="unknown_fit"]');
  await expect(card.locator('output')).toHaveText('2');
  await card.getByRole('button',{name:'Open',exact:true}).click();
  const list=page.getByRole('region',{name:'Unknown fit',exact:true});
  const target=list.getByRole('button',{name:/^Alpha Fixture Buyer/});
  const adjacent=list.getByRole('button',{name:/^Beta Fixture Buyer/});
  await expect(list.locator('.review-pagination span')).toHaveText('1–2 / 2');
  await expect(adjacent).toBeVisible();
  await target.click();
  await list.getByRole('dialog').getByRole('button',{name:'Discuss in Studio',exact:true}).click();
  const back=page.getByRole('button',{name:'Back to review queue'});
  await expect(back).toBeVisible();
  const origin=new URL(page.url()).searchParams;
  expect(origin.get('return_buyer')).toBe(seeded.target);
  expect(origin.get('return_review')).toBe('unknown_fit');
  const assessment=await fixture('assess',seeded.project,seeded.run,seeded.target);
  expect(assessment).toEqual({buyer:seeded.target,verdict:'match',evidence_ids:[seeded.evidence]});
  await back.click();
  await expect(adjacent).toBeFocused();
  await expect(target).toHaveCount(0);
  await expect(card.locator('output')).toHaveText('1');
  await expect(list.locator('.review-pagination span')).toHaveText('1–1 / 1');
  await list.getByRole('link',{name:'Open full Results'}).click();
  await expect(page.getByRole('combobox',{name:'Work queue filter'})).toHaveValue('unknown');
  await expect(page.getByText('Rows 1–1 of 1',{exact:true})).toBeVisible();
  await expect(page.locator('.live-buyer-row button[data-buyer-id]')).toHaveAttribute('data-buyer-id',seeded.adjacent);
});
