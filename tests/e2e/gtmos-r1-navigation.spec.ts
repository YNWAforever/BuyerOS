import {expect,test} from '@playwright/test';
import {resetLead} from './fixtures/lead-workflow';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const destinations=[
  {path:'/app/market-plans',en:'Market plans','zh-HK':'市場計劃'},
  {path:'/app/discover/edit',en:'Offer & ideal customer profile','zh-HK':'產品方案與理想客戶輪廓'},
  {path:'/app/runs',en:'Research runs','zh-HK':'研究進度'},
  {path:'/app/discover',en:'Prospect review','zh-HK':'潛在客戶審閱'},
  {path:'/app/outreach',en:'Outreach preparations','zh-HK':'聯絡準備'},
] as const;

test('retained live navigation uses the same destination names as its page headings and breadcrumbs',async({page,request})=>{
  test.setTimeout(75_000);
  await resetLead(request);
  await page.setViewportSize({width:390,height:844});
  await page.route(`**/projects/${project}/sales-tasks/capability`,async route=>{
    const live=await route.fetch();
    expect(live.status()).toBe(200);
    const response=await live.json();
    await route.fulfill({json:{...response,data:{...response.data,admission_enabled:false}}});
  });
  await signInWorkbench(page,true,'admin');
  await expect(page.locator('.live-scope-grid')).toBeVisible();
  const nav=page.getByRole('navigation',{name:/^(Workspace destinations|工作區導覽)$/});
  const language=page.getByRole('combobox',{name:/^(Language|語言)$/,exact:true});
  try{
    for(const locale of ['en','zh-HK'] as const){
      await language.selectOption(locale);
      await expect(page.locator('html')).toHaveAttribute('lang',locale);
      for(const destination of destinations){
        const label=destination[locale];
        const button=nav.getByRole('button',{name:label,exact:true});
        await button.click();
        await expect(page).toHaveURL(url=>url.pathname===destination.path&&url.searchParams.get('workspace')===workspace&&url.searchParams.get('project')===project);
        await expect(button).toHaveAttribute('aria-current','page');
        await expect(page.getByRole('heading',{level:1})).toHaveText(label);
        await expect(page.locator('.live-breadcrumb b')).toHaveText(label);
        await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      }
      await expect(nav.getByRole('button',{name:/^(Conversation Studio|對話工作室)$/})).toHaveCount(0);
    }
  }finally{
    await language.selectOption('en');
  }
});
