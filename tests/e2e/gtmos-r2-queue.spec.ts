import {expect,test} from '@playwright/test';
import {apiBase,bearer,leadBuyer,leadProject,mutateCase,resetLead,signInLead,workspace} from './fixtures/lead-workflow';

const buyerTwo='e3200000-0000-4000-8000-000000000002';
const buyerThree='e3200000-0000-4000-8000-000000000003';
const ownerId='e3700000-0000-4000-8000-000000000017';
const ownerName='Fixture Morgan Chan';
const workspaceApi=`http://127.0.0.1:8000/v1/workspaces/${workspace}`;
const dueBefore='2026-11-23';
const stage='review_preparation';

test.use({viewport:{width:390,height:844}});
test.beforeEach(async({request})=>{
  await resetLead(request);
  const response=await request.post('http://127.0.0.1:8000/fixture/lead-scenario',{data:{scenario:'paged_owners'}});
  expect(response.ok(),await response.text()).toBe(true);
});

test('a filtered count opens exactly the companies counted and keeps the active criterion',async({page,request})=>{
  test.setTimeout(90_000);
  for(const [buyer,due] of [[leadBuyer,dueBefore],[buyerTwo,dueBefore],[buyerThree,'2026-12-15']]){
    const response=await request.get(`${apiBase}/buyers/${buyer}/lead-workflow`,{headers:bearer});
    expect(response.ok(),await response.text()).toBe(true);
    await mutateCase(request,buyer,(await response.json()).data.version,'Fixture follow-up',due);
  }
  const scope={lead_owner:'unassigned',lead_due:dueBefore,lead_stage:stage};
  await signInLead(page,`/app/operations?${new URLSearchParams(scope)}`);
  const panel=page.getByRole('region',{name:'Lead workflow',exact:true});
  const rows=panel.locator('[data-lead-buyer]');
  const visibleIds=()=>rows.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-lead-buyer')));
  const count=panel.getByRole('link',{name:'Priority companies: 1 / 8',exact:true});
  await expect(count).toBeVisible();
  expect(await visibleIds()).toEqual([leadBuyer]);
  const destination=new URL((await count.getAttribute('href'))!,page.url());
  expect(Object.fromEntries(destination.searchParams)).toEqual({workspace,project:leadProject,lead_qualifies:'priority_company',...scope});
  const loaded=page.waitForResponse(response=>{
    const url=new URL(response.url());
    return url.pathname.endsWith(`/projects/${leadProject}/lead-workflow`)&&url.searchParams.get('qualifies_for')==='priority_company';
  });
  await count.click();
  const response=await loaded;
  expect(response.ok(),await response.text()).toBe(true);
  expect(Object.fromEntries(new URL(response.url()).searchParams)).toMatchObject({owner_unassigned:'true',due_before:dueBefore,stage,qualifies_for:'priority_company'});
  const {data}=await response.json();
  expect(data.metrics.priority_companies).toBe(1);
  expect(data.items.map((row:{buyer_id:string})=>row.buyer_id)).toEqual([leadBuyer]);
  await expect.poll(visibleIds).toEqual([leadBuyer]);
  const companyEvidence=panel.getByRole('link',{name:'Company evidence: 1 / 24',exact:true});
  await expect(companyEvidence).toHaveAttribute('href',destination.pathname+destination.search);
  await companyEvidence.click();
  await page.reload();
  await expect(panel.getByRole('combobox',{name:'Owner',exact:true})).toHaveValue('unassigned');
  await expect(panel.getByLabel('Due on or before',{exact:true})).toHaveValue(dueBefore);
  await expect(panel.getByRole('combobox',{name:'Work stage',exact:true})).toHaveValue(stage);
  await expect.poll(visibleIds).toEqual([leadBuyer]);
});

test('an owner beyond the first directory page appears only for authorized queue readers',async({page,request})=>{
  test.setTimeout(75_000);
  const directory=await request.get(`${workspaceApi}/eligible-assignees?limit=20`,{headers:bearer});
  expect(directory.ok(),await directory.text()).toBe(true);
  const {data:first}=await directory.json();
  expect(first.total).toBe(21);
  expect(first.items.map((member:{user_id:string})=>member.user_id)).not.toContain(ownerId);
  const second=await request.get(`${workspaceApi}/eligible-assignees?offset=20&limit=20`,{headers:bearer});
  expect(second.ok(),await second.text()).toBe(true);
  expect((await second.json()).data.items).toMatchObject([{user_id:ownerId,display_name:ownerName}]);

  await signInLead(page,'/app/operations');
  const panel=page.getByRole('region',{name:'Lead workflow',exact:true});
  const row=panel.locator(`[data-lead-buyer="${buyerTwo}"]`);
  const owner=panel.getByRole('combobox',{name:'Owner',exact:true});
  await expect(panel.getByRole('button',{name:'More members',exact:true})).toBeVisible();
  await expect(owner.locator(`option[value="${ownerId}"]`)).toHaveCount(0);
  await expect(row).toContainText(`Owner: ${ownerName}`);
  await panel.getByRole('searchbox',{name:'Find owner',exact:true}).fill('No matching colleague in fixture');
  await expect(panel.getByRole('button',{name:'More members',exact:true})).toHaveCount(0);
  await expect(row).toContainText(`Owner: ${ownerName}`);
  await page.goto(`/app/operations?${new URLSearchParams({workspace,project:leadProject,lead_owner:ownerId,lead_due:'2026-01-01'})}`);
  await expect(panel.getByText('Matching companies: 0',{exact:true})).toBeVisible();
  await expect(owner.locator(`option[value="${ownerId}"]`)).toHaveText(ownerName);
  await expect(owner).toHaveValue(ownerId);

  for(const role of ['reviewer','viewer']){
    const headers={Authorization:`Bearer fixture-${role}`};
    expect((await request.get(`${workspaceApi}/eligible-assignees?limit=20`,{headers})).status()).toBe(403);
    const response=await request.get(`${apiBase}/lead-workflow?owner_user_id=${ownerId}`,{headers});
    expect(response.ok(),await response.text()).toBe(true);
    const {data}=await response.json();
    expect(data.items.map((item:{buyer_id:string})=>item.buyer_id)).toEqual([buyerTwo]);
    expect(data.owner_names).toEqual({});
  }
});
