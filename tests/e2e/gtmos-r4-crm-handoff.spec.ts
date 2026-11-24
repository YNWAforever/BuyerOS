import {randomUUID} from 'node:crypto';
import {expect,test} from '@playwright/test';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const fixture='http://127.0.0.1:8000';
const root=`${fixture}/v1/workspaces/${workspace}/projects/${project}/commercial`;
const scope=`workspace=${workspace}&project=${project}`;
const headers=(actor:string)=>({Authorization:`Bearer fixture-${actor}`,'Idempotency-Key':randomUUID()});
const handoff=/^(CRM handoff|CRM 交接)$/;

test('approve the exact CRM creation and recover a lost acknowledgement by request ID',async({page,request})=>{
  test.setTimeout(100_000);
  const accounts=await request.get(`${root}/accounts`,{headers:headers('reviewer')});
  expect(accounts.ok(),await accounts.text()).toBe(true);
  const account=(await accounts.json()).data.items.find((row:{display_name:string})=>row.display_name==='Harbour Supply').id;
  const matching=`${root}/accounts/${account}/crm-match`;
  const comparison=(await (await request.get(matching,{headers:headers('reviewer')})).json()).data;
  if(comparison.history[0]?.source.external_id!=='sg-103'){
    const match=await request.post(matching,{headers:headers('reviewer'),data:{external_id:'sg-103',source_revision:1,
      local_digest:comparison.local_digest,expected_version:comparison.current_version,reason:'Match the Singapore company registry.'}});
    expect(match.ok(),await match.text()).toBe(true);
  }
  const create=await request.post(`${root}/accounts/${account}/opportunities`,{headers:headers('admin'),data:{name:'Trial cartons',
    offer:'Wholesale sample cartons',stage:'proposal',currency:'SGD',next_action:'Review delivery window',
    owner_membership_id:'e0000000-0000-4000-8000-000000000003'}});
  expect(create.ok(),await create.text()).toBe(true);
  const opportunity=(await create.json()).data.id;
  const url=`/app/accounts?${scope}&account=${account}&opportunity=${opportunity}`;
  const api=`${matching}/opportunities/${opportunity}/handoff`;
  await page.setViewportSize({width:390,height:844});
  await signInWorkbench(page,true,'reviewer',url);
  await page.locator('summary').filter({hasText:handoff}).click();
  const panel=page.getByRole('region',{name:handoff});
  await expect(panel).toContainText('sg-103');
  await panel.getByRole('combobox',{name:/^(CRM destination|CRM 目的地)$/}).selectOption('existing-sg');
  await expect(panel.getByRole('row').filter({hasText:/Qualification/})).toContainText('CRM');
  await expect(panel.getByRole('button',{name:/^(Approve link|核准連結)$/})).toBeVisible();
  await panel.getByRole('combobox',{name:/^(CRM destination|CRM 目的地)$/}).selectOption('');
  await panel.getByRole('button',{name:/^(Approve create|核准建立)$/}).click();
  await expect(panel.getByRole('status')).toHaveText(/^(Queued|已排隊)$/);
  const queued=(await (await request.get(api,{headers:headers('reviewer')})).json()).data.handoff;
  const tick=async()=>{
    const response=await request.post(`${fixture}/fixture/crm-handoff/${account}/${opportunity}/${queued.request_id}`,{headers:headers('admin')});
    expect(response.ok(),await response.text()).toBe(true);
    return (await response.json()).state;
  };
  expect(await tick()).toBe('unknown');
  await panel.getByRole('button',{name:/^(Refresh status|重新載入狀態)$/}).click();
  await expect(panel.getByRole('status')).toHaveText(/^(Awaiting acknowledgement|等待確認)$/);
  expect(await tick()).toBe('accepted');
  await page.reload();
  await page.locator('summary').filter({hasText:handoff}).click();
  await expect(panel.getByRole('status')).toHaveText(/^(Accepted|已接納)$/);
  await expect(panel.getByText(queued.request_id,{exact:true})).toBeVisible();
  await expect(panel.getByText(new RegExp(`deal-${queued.request_id}$`))).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
