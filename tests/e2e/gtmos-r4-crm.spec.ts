import {expect,test} from '@playwright/test';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const scope=`workspace=${workspace}&project=${project}`;
const matching=/^(CRM matching|CRM 帳戶配對)$/;
const confirmed=/^(Current match|目前配對) · sg-103 · SG$/;

test('review two same-name CRM companies and reopen the exact decision as a viewer',async({page,browser,baseURL})=>{
  test.setTimeout(90_000);
  await page.setViewportSize({width:390,height:844});
  await signInWorkbench(page,true,'reviewer',`/app/accounts?${scope}`);
  await page.getByRole('article').filter({hasText:'Harbour Supply'}).getByRole('link',{name:/^(Open account|開啟商業帳戶)$/}).click();
  const panel=page.getByRole('region',{name:matching});
  await expect(panel.getByRole('region',{name:/^(Local account|本地帳戶)$/})).toContainText('SG-FIXTURE-103');
  await expect(panel.getByRole('radio',{name:'Harbour Supply · hk-204'})).toBeVisible();
  await expect(panel.getByText('HK-FIXTURE-204',{exact:true})).toBeVisible();
  await panel.getByRole('radio',{name:'Harbour Supply · sg-103'}).check();
  await panel.getByRole('textbox',{name:/^(Review reason|審核原因)$/}).fill('The company registry identifies the Singapore subsidiary.');
  await panel.getByRole('button',{name:/^(Confirm match|確認配對)$/}).click();
  await expect(panel.locator('summary').filter({hasText:confirmed})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const href=new URL(page.url());
  expect(href.searchParams.get('account')).toBeTruthy();
  const context=await browser.newContext({baseURL});
  try{
    const readOnly=await context.newPage();
    await signInWorkbench(readOnly,true,'viewer',href.pathname+href.search);
    const record=readOnly.getByRole('region',{name:matching});
    await record.locator('summary').filter({hasText:confirmed}).click();
    await expect(record.getByText(/The company registry identifies the Singapore subsidiary/)).toBeVisible();
    await expect(record.getByRole('button',{name:/^(Confirm match|確認配對)$/})).toHaveCount(0);
    await readOnly.reload();
    await expect(record.locator('summary').filter({hasText:confirmed})).toBeVisible();
  }finally{await context.close();}
});
