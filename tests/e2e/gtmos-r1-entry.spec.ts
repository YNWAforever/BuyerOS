import {expect,test,type Page} from '@playwright/test';
import {resetLead} from './fixtures/lead-workflow';
import {signInWorkbench,workspace} from './fixtures/workbench-auth';

const mobile={width:390,height:844};

test('a returning reviewer can reach pending work from the first mobile viewport',async({page,request})=>{
  await resetLead(request);
  await page.setViewportSize(mobile);
  await signInWorkbench(page,true,'reviewer');
  const attention=page.getByRole('region',{name:'Needs attention',exact:true});
  const pending=attention.getByRole('button',{name:/^Awaiting review/});
  await expect(pending).toBeInViewport({ratio:1});
  const ask=page.getByRole('heading',{name:'Ask BuyerOS',exact:true});
  const starters=page.getByRole('region',{name:'Start with a task',exact:true});
  await expect(starters.getByRole('button')).toHaveCount(6);
  await expect(page.getByRole('heading',{level:1})).toHaveCount(1);
  const [actionBox,askBox,starterBox]=await Promise.all([pending.boundingBox(),ask.boundingBox(),starters.boundingBox()]);
  expect(actionBox!.y).toBeLessThan(askBox!.y);
  expect(askBox!.y).toBeLessThan(starterBox!.y);
  await pending.click();
  await expect(page).toHaveURL(url=>url.pathname==='/app/results'&&url.searchParams.get('review')==='awaiting_review');
  await expect(page.getByRole('combobox',{name:'Review filter',exact:true})).toHaveValue('awaiting_review');
});

async function emptyWorkspace(page:Page,role:'access'|'viewer',locale:'en'|'zh-HK'){
  await page.addInitScript(language=>localStorage.setItem('buyeros.locale',language),locale);
  await page.route(`**/v1/workspaces/${workspace}/projects?*`,async route=>{
    if(route.request().method()!=='GET')return route.continue();
    const authorized=await route.fetch();
    expect(authorized.status()).toBe(200);
    const response=await authorized.json();
    await route.fulfill({json:{...response,data:{...response.data,items:[],offset:0,total:0}}});
  });
  await signInWorkbench(page,false,role,`/app?workspace=${workspace}`);
}

test('an empty workspace offers project creation to the operator and access guidance to the viewer',async({browser,request})=>{
  await resetLead(request);
  const operatorContext=await browser.newContext({viewport:mobile});
  const viewerContext=await browser.newContext({viewport:mobile});
  try{
    const operator=await operatorContext.newPage(),viewer=await viewerContext.newPage();
    await emptyWorkspace(operator,'access','en');
    const entry=operator.getByRole('region',{name:'Create your first project',exact:true});
    const create=entry.getByRole('button',{name:'New project',exact:true});
    await expect(create).toBeInViewport({ratio:1});
    await expect(operator.getByRole('heading',{level:1})).toHaveCount(1);
    await create.click();
    await expect(operator).toHaveURL(url=>url.pathname==='/app/discover/new'&&url.searchParams.get('workspace')===workspace);
    await expect(operator.getByLabel('Company name',{exact:true})).toBeVisible();

    await emptyWorkspace(viewer,'viewer','zh-HK');
    const guidance=viewer.getByRole('region',{name:'沒有可用專案',exact:true});
    await expect(guidance.getByText('請聯絡工作區管理員以取得專案存取權。',{exact:true})).toBeInViewport({ratio:1});
    await expect(viewer.getByRole('heading',{level:1})).toHaveCount(1);
    await expect(viewer.getByRole('button',{name:/^(New project|新增專案)$/})).toHaveCount(0);
    await expect(viewer.getByRole('textbox')).toHaveCount(0);
  }finally{
    await operatorContext.close();await viewerContext.close();
  }
});
