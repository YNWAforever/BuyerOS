import {expect,test,type Page} from '@playwright/test';
import {apiBase,leadBuyer,leadProject,resetLead,signInLead,workspace} from './fixtures/lead-workflow';
import {project as otherProject} from './fixtures/workbench-auth';

const operator={Authorization:'Bearer fixture-access'};
const viewer={Authorization:'Bearer fixture-viewer'};
const viewerMembership='e0000000-0000-4000-8000-000000000007';
const otherApi=apiBase.replace(leadProject,otherProject);
const firstDoc='e3600000-0000-4000-8000-000000000001';
const secondDoc='e3600000-0000-4000-8000-000000000002';
const searchDialog=(page:Page)=>page.getByRole('dialog',{name:'Search project',exact:true});
async function search(page:Page,query:string){
  const trigger=page.getByRole('button',{name:'Search project',exact:true});
  const dialog=searchDialog(page);
  if(!await dialog.isVisible())await trigger.press('Enter');
  const input=dialog.getByRole('searchbox',{name:'Search by name or reference',exact:true});
  await expect(input).toBeFocused();
  await input.fill(query);
  await input.press('Enter');
  return dialog;
}

test('shell search enforces current roles and opens scoped results by keyboard on mobile',async({page,request})=>{
  test.setTimeout(100_000);
  await resetLead(request);
  const note=`Project search note ${crypto.randomUUID()}`;
  const made=await request.post(`${apiBase}/conversation-threads`,{headers:{...operator,'Idempotency-Key':crypto.randomUUID()},data:{
    title:'Private purchasing discussion',template_id:'custom',sources:[],runs:[],messages:[{text:note}],confirmed:true,
  }});
  expect(made.status(),await made.text()).toBe(201);
  const thread=(await made.json()).data;
  const searchApi=(query:string)=>`${apiBase}/search?${new URLSearchParams({q:query})}`;
  const results=async(url:string,headers=operator)=>{
    const response=await request.get(url,{headers});
    expect(response.ok(),await response.text()).toBe(true);
    expect(response.headers()['cache-control']).toContain('no-store');
    return (await response.json()).data.groups;
  };
  expect((await request.get(searchApi(note))).status()).toBe(401);
  expect((await request.get(searchApi('  '),{headers:viewer})).status()).toBe(422);
  expect((await results(searchApi(note))).discussion.items.map((row:{id:string})=>row.id)).toEqual([thread.id]);
  expect((await results(searchApi(note),viewer)).discussion.items).toEqual([]);
  expect((await results(searchApi(thread.id),viewer)).discussion.items).toEqual([]);
  expect((await results(searchApi('%_'))).prospect.items).toEqual([]);
  const matches=(await results(searchApi('Fixture Rice Buyer'))).prospect;
  expect(matches.items).toHaveLength(8);
  expect(matches.more).toBe(true);
  expect((await results(searchApi(secondDoc),viewer)).document.items).toMatchObject([{id:secondDoc,revision:4}]);
  expect((await results(`${otherApi}/search?q=${leadBuyer}`,viewer)).prospect.items).toEqual([]);
  const foreignDoc=await request.get(`http://127.0.0.1:8000/v1/workspaces/${workspace}/offer-documents/${firstDoc}?project_id=${otherProject}`,{headers:viewer});
  expect(foreignDoc.status()).toBe(404);
  const grant=await request.put(`${apiBase}/conversation-threads/${thread.id}/shares/${viewerMembership}`,{
    headers:{...operator,'Idempotency-Key':crypto.randomUUID(),'If-Match':`"${thread.version}"`},data:{role:'viewer'},
  });
  expect(grant.ok(),await grant.text()).toBe(true);
  const shared=(await grant.json()).data;

  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('buyeros.locale','en'));
  await signInLead(page,'/app/overview','viewer');
  let dialog=await search(page,'Fixture Rice Buyer 21');
  const prospect=dialog.getByRole('link',{name:'Fixture Rice Buyer 21',exact:true});
  await expect(prospect).toBeVisible();
  const destination=new URL((await prospect.getAttribute('href'))!,page.url());
  expect(destination.searchParams.get('project')).toBe(leadProject);
  await prospect.focus();
  await page.keyboard.press('Enter');
  const dossier=page.getByRole('dialog',{name:'Buyer details: Fixture Rice Buyer 21'});
  await expect(dossier).toBeVisible();
  await dossier.getByRole('button',{name:'Close details',exact:true}).click();
  await expect(dossier).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Refresh results',exact:true})).toBeFocused();

  dialog=await search(page,'Fixture trial terms');
  const doc=dialog.getByRole('link',{name:'Fixture trial terms.txt',exact:true});
  await expect(doc).toBeVisible();
  await expect(dialog.getByText('Revision 4',{exact:false})).toBeVisible();
  await expect(dialog.locator('time[datetime]')).toHaveCount(1);
  await doc.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`document=${secondDoc}`));
  await expect(page.getByRole('heading',{name:'Fixture trial terms.txt',exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:'Open in offer',exact:true})).toHaveCount(0);

  await page.route('**/search?q=temporary*',route=>route.fulfill({status:503,json:{code:'TEMPORARY_UNAVAILABLE'}}));
  dialog=await search(page,'temporary');
  await expect(dialog.getByRole('alert')).toHaveText('Project search unavailable. Try again.');
  await expect(dialog.getByText('No records match your search.')).toHaveCount(0);
  await search(page,'no matching record zz99');
  await expect(dialog.getByRole('status')).toHaveText('No records match your search.');
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button',{name:'Close',exact:true})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button',{name:'Search project',exact:true})).toBeFocused();

  dialog=await search(page,note);
  await dialog.getByRole('link',{name:'Private purchasing discussion',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/app/discussions/s/${thread.id}`));
  await expect(page.locator('.conversation-transcript')).toContainText(note);
  await expect(page.getByRole('textbox',{name:'Message BuyerOS'})).toBeDisabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  const revoke=await request.delete(`${apiBase}/conversation-threads/${thread.id}/shares/${viewerMembership}`,{
    headers:{...operator,'If-Match':`"${shared.version}"`},
  });
  expect(revoke.ok(),await revoke.text()).toBe(true);
  expect((await results(searchApi(note),viewer)).discussion.items).toEqual([]);

  await page.goto(`/app/documents?${destination.searchParams.toString()}&document=${firstDoc}`);
  await expect(page.getByRole('heading',{name:'Fixture product.pptx',exact:true,level:2})).toBeVisible();
  await expect(page.getByRole('heading',{level:1})).toHaveText('Documents');
  await expect(page.locator('.live-breadcrumb b')).toHaveText('Documents');
  const trigger=page.getByRole('button',{name:'Search project',exact:true});
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const delay='**/search?q=Fixture+product*';
  await page.route(delay,async route=>{
    const result=await route.fetch();
    await held;
    await route.fulfill({response:result}).catch(()=>{});
  });
  try{
    const requested=page.waitForRequest(row=>row.url().includes('/search?q=Fixture+product'));
    await search(page,'Fixture product');
    await requested;
    await page.keyboard.press('Escape');
    await page.getByRole('combobox',{name:'Project',exact:true}).selectOption(otherProject);
    await expect(page).toHaveURL(new RegExp(`project=${otherProject}`));
    expect(new URL(page.url()).searchParams.has('document')).toBe(false);
  }finally{release();}
  await page.unroute(delay);
  await expect(page.getByRole('heading',{name:'Fixture product.pptx',exact:true})).toHaveCount(0);
  await trigger.click();
  await expect(searchDialog(page).getByRole('searchbox')).toHaveValue('');
  await expect(searchDialog(page).getByRole('link',{name:'Fixture product.pptx',exact:true})).toHaveCount(0);
  await search(page,firstDoc);
  await expect(searchDialog(page).getByRole('status')).toHaveText('No records match your search.');
});
