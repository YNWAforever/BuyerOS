import {randomUUID} from 'node:crypto';
import {expect,test} from '@playwright/test';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const scope=`workspace=${workspace}&project=${project}`;
const origin='http://127.0.0.1:8000';
const reviewer={Authorization:'Bearer fixture-reviewer'},admin={Authorization:'Bearer fixture-admin'};

test('assign a replayed reply and follow its original records from the sales work queue',async({page,request,browser,baseURL})=>{
  test.setTimeout(120_000);
  const url=`${origin}/v1/workspaces/${workspace}/projects/${project}/email-campaigns/${randomUUID()}`;
  const draft={audience:'direct',sender:'pilot',template:'intro',subject:'Sample terms for {{company}}',body:'Original offer for {{name}}.',
    local_time:'2020-01-02T09:30',zone:'Asia/Singapore'};
  let version=0,digest:string|null=null;
  async function change(action:string,content:typeof draft|null=null){
    const result=await request.post(url,{headers:{...reviewer,'Idempotency-Key':randomUUID()},data:{action,draft:content,expected_version:version,digest}});
    expect(result.ok(),await result.text()).toBe(true);
    ({version,digest}=(await result.json()).data);
  }
  await change('save',draft);await change('submit');await change('approve');await change('schedule');
  expect((await request.post(`${origin}/fixture/advance-campaign-dispatch`,{headers:admin})).ok()).toBe(true);
  const [{request_id}]=(await (await request.get(url,{headers:reviewer})).json()).data.deliveries;
  async function inbound(){
    const result=await request.post(`${origin}/fixture/campaign-reply/${request_id}`,{headers:admin});
    expect(result.ok(),await result.text()).toBe(true);return (await result.json()).id as string;
  }
  const id=await inbound();expect(await inbound()).toBe(id);
  await change('save',{...draft,subject:'A later campaign draft'});
  await page.setViewportSize({width:390,height:844});
  await signInWorkbench(page,true,'reviewer',`/app/outreach?${scope}`);
  const inbox=page.getByRole('region',{name:/^(Reply inbox|回覆收件箱)$/});
  const row=inbox.locator('article').filter({has:page.locator(`a[href*="reply=${id}"]`)});
  await expect(row).toHaveCount(1);
  await row.getByRole('link',{name:/^(Open reply|開啟回覆)$/}).click();
  const selected=page.getByRole('region',{name:/^(Original reply|原始回覆)$/});
  await expect(selected).toContainText('Please send the wholesale sample quantities and lead times.');
  await selected.getByRole('combobox',{name:/^(Sales owner|銷售負責人)$/}).selectOption('e0000000-0000-4000-8000-000000000003');
  await selected.getByRole('combobox',{name:/^(Opportunity|商機)$/}).selectOption({label:'Harbour Foods sample order'});
  await selected.getByRole('button',{name:/^(Assign follow-up|指派跟進)$/}).click();
  await expect(selected.getByRole('link',{name:'Harbour Foods sample order'})).toBeVisible();
  await expect(selected.getByRole('button',{name:/^(Accept follow-up|接手跟進)$/})).toHaveCount(0);

  const sales=await browser.newContext({baseURL,viewport:{width:390,height:844}});
  try{
    const owner=await sales.newPage();
    await signInWorkbench(owner,true,'access',`/app/operations?${scope}`);
    const queue=owner.getByRole('region',{name:/^(My campaign follow-ups|我的推廣跟進)$/});
    await queue.locator(`a[href*="reply=${id}"]`).click();
    const original=owner.getByRole('region',{name:/^(Original reply|原始回覆)$/});
    await original.getByRole('button',{name:/^(Accept follow-up|接手跟進)$/}).click();
    await expect(original.getByText(/^(Accepted|已接手) ·/)).toBeVisible();
    await original.locator('summary').filter({hasText:/^(Original email|原始電郵)$/}).click();
    await expect(original.getByText('Original offer for Mei.',{exact:true})).toBeVisible();
    await original.getByRole('link',{name:/^(Open campaign revision|開啟推廣修訂) 1$/}).click();
    const campaign=owner.getByRole('region',{name:/^(Email campaigns|電郵推廣活動)$/});
    await expect(campaign.getByRole('combobox',{name:/^(Revision history|修訂紀錄)$/}).locator('option:checked')).toHaveText(/^(Revision 1 · approved|修訂 1 · 已批准)$/);
    await expect(campaign.getByRole('region',{name:/^(Saved preview|已儲存的預覽)$/}).getByText('Original offer for Mei.',{exact:true})).toBeVisible();
    await owner.goto(`/app/outreach?${scope}&reply=${id}`);
    await original.getByRole('link',{name:'Harbour Foods sample order'}).click();
    await expect(owner.getByRole('region',{name:/^(Commercial account|商業帳戶)$/}).getByRole('heading')).toHaveText('Harbour Foods');
    await expect(owner.getByRole('region',{name:/^(Opportunities|商機)$/})).toContainText('Harbour Foods sample order');
    await owner.goto(`/app/operations?${scope}`);
    await expect(queue.locator('article').filter({has:owner.locator(`a[href*="reply=${id}"]`)})).toContainText(/Accepted|已接手/);
  }finally{await sales.close();}
  const counts=await (await request.get(`${origin}/fixture/lead-counts`)).json();
  expect(counts).toMatchObject({fixture_only:true,provider_operations:0,send_events:0});
});
