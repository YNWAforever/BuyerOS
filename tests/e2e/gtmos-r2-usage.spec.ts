import {expect,test,type Page} from '@playwright/test';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const usagePath=`/v1/workspaces/${workspace}/projects/${project}/usage`;
const time=(date:string)=>`${date}T00:00:00.000Z`;
const usageRead=(page:Page)=>page.waitForResponse(response=>{
  const url=new URL(response.url());
  return url.pathname===usagePath&&response.request().method()==='GET';
});

test.use({viewport:{width:390,height:844},timezoneId:'America/Los_Angeles'});

test('usage reports the applied UTC period independently of date edits and the current budget',async({page})=>{
  test.setTimeout(75_000);
  await signInWorkbench(page,true,'access',`/app/results?workspace=${workspace}&project=${project}`);
  const usage=page.getByRole('region',{name:'Usage',exact:true});
  const period=usage.getByRole('region',{name:'Usage for the applied period',exact:true});
  const current=usage.getByRole('region',{name:'Current budget and holds',exact:true});
  const from=usage.getByLabel('From UTC',{exact:true});
  const to=usage.getByLabel('To UTC',{exact:true});
  const apply=usage.getByRole('button',{name:'Apply period',exact:true});
  await expect(period).toBeVisible();
  await from.fill('2026-04-01');
  await to.fill('2026-05-01');
  const april=usageRead(page);
  await apply.click();
  const response=await april;
  expect(response.ok(),await response.text()).toBe(true);
  const {data}=await response.json();
  expect(Date.parse(data.from)).toBe(Date.parse(time('2026-04-01')));
  expect(Date.parse(data.to)).toBe(Date.parse(time('2026-05-01')));
  await expect(period).toContainText('2026-04-01 to 2026-05-01 UTC, excluding the end date.');
  await expect(period.locator('.activity').filter({hasText:'Settled metered cost'})).toContainText(`${data.total_settled.amount} USD`);
  await expect(period.locator('.activity').filter({hasText:'Blended cost per accepted company'})).toContainText('—');
  await expect(period.getByText('Active holds',{exact:true})).toHaveCount(0);
  await expect(current.getByText('Settled metered cost',{exact:true})).toHaveCount(0);
  await expect(current.getByText('Remaining approved budget for the current billing period',{exact:true})).toBeVisible();
  await expect(current.locator('.activity').filter({hasText:'Active holds'})).toContainText(`${data.total_reserved.amount} USD`);
  await expect(current.locator('time')).toHaveAttribute('datetime',data.as_of);
  await period.getByText('How these metrics are calculated',{exact:true}).click();
  await expect(period.getByText(data.denominator_definition,{exact:true})).toBeVisible();
  await expect(period.getByText('Settled cost by category',{exact:true})).toBeVisible();
  await expect(current.getByText('Active holds by category',{exact:true})).toBeVisible();

  await from.fill('2026-02-01');
  await to.fill('2026-03-01');
  const pending=usage.getByText('Apply the edited dates to change the report period.',{exact:true});
  await expect(pending).toBeVisible();
  const refreshed=usageRead(page);
  await usage.getByRole('button',{name:'Refresh usage',exact:true}).click();
  const refreshResponse=await refreshed;
  expect(refreshResponse.ok(),await refreshResponse.text()).toBe(true);
  expect(Object.fromEntries(new URL(refreshResponse.url()).searchParams)).toEqual({from:time('2026-04-01'),to:time('2026-05-01')});
  await expect(from).toHaveValue('2026-02-01');
  await expect(to).toHaveValue('2026-03-01');
  await expect(period).toContainText('2026-04-01 to 2026-05-01 UTC, excluding the end date.');
  await expect(pending).toBeVisible();
  const february=usageRead(page);
  await apply.click();
  const updated=await february;
  expect(updated.ok(),await updated.text()).toBe(true);
  expect(Object.fromEntries(new URL(updated.url()).searchParams)).toEqual({from:time('2026-02-01'),to:time('2026-03-01')});
  await expect(period).toContainText('2026-02-01 to 2026-03-01 UTC, excluding the end date.');
  await expect(pending).toHaveCount(0);

  const language=page.getByRole('combobox',{name:/^(Language|語言)$/,exact:true});
  if(!await language.isVisible())await page.locator('summary[aria-label="Account menu"]').click();
  try{
    await language.selectOption('zh-HK');
    const translated=page.getByRole('region',{name:'使用量',exact:true});
    const translatedPeriod=translated.getByRole('region',{name:'已套用區間的使用量',exact:true});
    await expect(translated.getByLabel('開始日期（UTC）',{exact:true})).toHaveValue('2026-02-01');
    await expect(translatedPeriod).toContainText('UTC 2026-02-01 至 2026-03-01，不包括結束日期。');
    await translatedPeriod.getByText('指標計算方式',{exact:true}).click();
    await expect(translatedPeriod.getByText(/公司按專案去重/)).toBeVisible();
    await expect(translated.getByRole('region',{name:'現行預算與預留金額',exact:true})).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  }finally{
    if(!await language.isVisible())await page.locator('.live-account > summary').click();
    await language.selectOption('en');
    await expect(page.locator('html')).toHaveAttribute('lang','en');
  }
});
