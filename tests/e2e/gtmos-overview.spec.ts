import {randomUUID} from 'node:crypto';
import {expect,test,type APIResponse} from '@playwright/test';
import {apiBase as otherProject} from './fixtures/lead-workflow';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const fixture='http://127.0.0.1:8000';
const scope=`workspace=${workspace}&project=${project}`;
const campaignApi=`${fixture}/v1/workspaces/${workspace}/projects/${project}/email-campaigns`;
const bearer=(actor:string)=>({Authorization:`Bearer fixture-${actor}`,'Idempotency-Key':randomUUID()});

test('reports use scoped windows, denominators, currency and pinned source links',async({page,request})=>{
  test.setTimeout(90_000);
  const id=randomUUID(),url=`${campaignApi}/${id}`;
  const draft={audience:'direct',sender:'pilot',template:'intro',subject:'Wholesale for {{company}}',body:'Hello {{name}}, see our samples.',
    local_time:'2020-04-02T09:30',zone:'Asia/Singapore'};
  let version=0,digest:string|null=null;
  for(const action of ['save','submit','approve','schedule']){
    const response:APIResponse=await request.post(url,{headers:bearer('reviewer'),data:{action,expected_version:version,digest,draft:action==='save'?draft:null}});
    expect(response.ok(),await response.text()).toBe(true);
    ({version,digest}=(await response.json()).data);
  }
  const dispatch=await request.post(`${fixture}/fixture/advance-campaign-dispatch`,{headers:bearer('admin')});
  expect(dispatch.ok(),await dispatch.text()).toBe(true);
  const [{request_id}]=(await (await request.get(url,{headers:bearer('viewer')})).json()).data.deliveries;
  const reply=await request.post(`${fixture}/fixture/campaign-reply/${request_id}`,{headers:bearer('admin')});
  expect(reply.ok(),await reply.text()).toBe(true);
  for(const endpoint of ['email-campaigns/overview','order-finance?summary=true']){
    expect((await request.get(`${otherProject}/${endpoint}`,{headers:bearer('viewer')})).status()).toBe(404);
  }
  await page.setViewportSize({width:390,height:844});
  await signInWorkbench(page,true,'viewer',`/app/overview?${scope}`);
  const nav=page.getByRole('navigation',{name:/^(Overview views|總覽檢視)$/});
  await expect(nav.getByRole('link',{name:/^(Summary|摘要)$/})).toHaveAttribute('aria-current','page');
  await expect(page.getByRole('heading',{name:/^(Daily work queue|每日工作佇列)$/})).toBeVisible();
  await nav.getByRole('link',{name:/^(Marketing|市場推廣)$/}).click();
  const marketing=page.getByRole('region',{name:/^(Marketing|市場推廣)$/});
  await expect(marketing).toContainText(/No messages were scheduled|沒有排程訊息/);
  await marketing.locator('input[name="report_start"]').fill('2020-04-02');
  await marketing.locator('input[name="report_end"]').fill('2020-04-03');
  await marketing.getByRole('button',{name:/^(Apply period|套用期間)$/}).click();
  await expect(marketing).toContainText('Asia/Singapore');
  await expect(marketing.locator('dd')).toHaveText(['1','1 / 1','0','0','0','1 / 1']);
  await nav.getByRole('link',{name:/^(Sales & delivery|銷售及交付)$/}).click();
  const sales=page.getByRole('region',{name:/^(Sales & delivery|銷售及交付)$/});
  await expect(sales.getByRole('row').filter({has:page.getByRole('rowheader',{name:'SGD',exact:true})})).toContainText(/SGD\s*640\.00/);
  await expect(sales.getByRole('row').filter({has:page.getByRole('rowheader',{name:'USD',exact:true})})).toContainText(/USD\s*70\.00/);
  await expect(sales).toContainText(/(Confirmed orders awaiting fulfilment|已確認且尚欠交付的訂單) · 2 \/ 2/);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await sales.getByRole('link',{name:/^(Open order and finance evidence|開啟訂單及財務證據)$/}).click();
  await expect(page).toHaveURL(/finance_revision=1/);
  await expect(page.getByRole('region',{name:/^(Orders and finance|訂單及財務)$/})).toContainText('CN-SG-101');
  await page.goto(`/app/overview?${scope}&view=sales`);
  const second=otherProject.split('/').at(-1)!;
  await page.getByRole('combobox',{name:/^(Business unit|業務單位)$/}).selectOption('unassigned',{timeout:10000});
  await expect(page.getByRole('combobox',{name:/^(Project|專案)$/})).toHaveValue(second);
  await expect(nav).toHaveCount(0);
  await expect(page.getByRole('heading',{name:/^(Daily work queue|每日工作佇列)$/})).toBeVisible();
  await expect(sales).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('view')).toBe(false);
});
