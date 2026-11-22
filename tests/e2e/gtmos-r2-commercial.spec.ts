import {expect,test,type APIResponse,type Page,type Response} from '@playwright/test';
import {leadProject} from './fixtures/lead-workflow';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const buyer='e2000000-0000-4000-8000-000000000001';
const scope=`workspace=${workspace}&project=${project}`;
const base=`http://127.0.0.1:8000/v1/workspaces/${workspace}/projects/${project}/commercial`;
const auth=(actor:string)=>({Authorization:`Bearer fixture-${actor}`});
const saved=(page:Page,method:string)=>page.waitForResponse(response=>response.request().method()===method&&response.url().includes('/commercial/'));

async function read(response:APIResponse|Response,status=200){
  expect(response.status(),await response.text()).toBe(status);
  return (await response.json()).data;
}

test('review a prospect account link and keep two opportunities independent',async({page,browser,request,baseURL})=>{
  test.setTimeout(100_000);
  await page.setViewportSize({width:390,height:844});
  const operatorContext=await browser.newContext({baseURL,viewport:{width:390,height:844}});
  const viewerContext=await browser.newContext({baseURL,viewport:{width:390,height:844}});
  try{
    const operator=await operatorContext.newPage(),viewer=await viewerContext.newPage();
    await signInWorkbench(page,true,'reviewer',`/app/discover?${scope}&buyer=${buyer}`);
    const dossier=page.getByRole('dialog',{name:'Buyer details: Buyer Fixture 01',exact:true});
    await dossier.getByRole('button',{name:'Commercial account',exact:true}).click();
    await expect(page).toHaveURL(url=>url.pathname==='/app/accounts'&&url.searchParams.get('buyer')===buyer);
    const link=page.getByRole('region',{name:'Prospect account link',exact:true});
    await expect(link.getByRole('heading',{name:'Buyer Fixture 01',exact:true})).toBeVisible();
    await expect(link.getByRole('button',{name:'Review and link prospect',exact:true})).toBeDisabled();
    await link.getByLabel('Reason for linking',{exact:true}).fill('Verified the company and domain in the named prospect.');
    const confirmed=saved(page,'POST');
    await link.getByRole('button',{name:'Review and link prospect',exact:true}).click();
    const account=await read(await confirmed,201);
    expect(account).toMatchObject({buyer_id:buyer,display_name:'Buyer Fixture 01'});
    await expect(page).toHaveURL(url=>url.searchParams.get('account')===account.id&&url.searchParams.get('project')===project);
    await expect(page.getByRole('region',{name:'Commercial account',exact:true}).getByRole('heading',{name:'Buyer Fixture 01',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'New opportunity',exact:true})).toHaveCount(0);

    const accountPath=`/app/accounts?${scope}&account=${account.id}`;
    const directory=await read(await request.get(`http://127.0.0.1:8000/v1/workspaces/${workspace}/eligible-assignees`,{headers:auth('access')}));
    const [firstOwner,secondOwner,thirdOwner]=directory.items.slice(0,3).map((row:{membership_id:string})=>row.membership_id);
    expect(new Set([firstOwner,secondOwner,thirdOwner]).size).toBe(3);
    await signInWorkbench(operator,true,'access',accountPath);
    const opportunities=operator.getByRole('region',{name:'Opportunities',exact:true});
    async function create(name:string,owner:string,currency:string,stage:string){
      await opportunities.getByRole('button',{name:'New opportunity',exact:true}).click();
      const form=opportunities.getByRole('form',{name:'New opportunity',exact:true});
      await expect(form.getByLabel('Opportunity name',{exact:true})).toBeFocused();
      await form.getByLabel('Opportunity name',{exact:true}).fill(name);
      await form.getByLabel('Offer',{exact:true}).fill('Fictional rice pallet offer');
      await form.getByLabel('Currency code',{exact:true}).fill(currency);
      await form.getByLabel('Stage',{exact:true}).selectOption(stage);
      await form.getByLabel('Opportunity owner',{exact:true}).selectOption(owner);
      await form.getByLabel('Next commitment',{exact:true}).fill('Confirm trial quantities');
      const response=saved(operator,'POST');
      await form.getByRole('button',{name:'Save opportunity',exact:true}).click();
      const row=await read(await response,201);
      await expect(opportunities.getByRole('heading',{name,exact:true})).toBeVisible();
      expect(row).toMatchObject({account_id:account.id,owner_membership_id:owner,currency,stage,version:1});
      return row;
    }
    const trial=await create('May trial shipment',firstOwner,'SGD','discovery');
    const annual=await create('Annual supply agreement',secondOwner,'USD','qualified');
    const trialCard=opportunities.locator('article').filter({hasText:'May trial shipment'});
    await trialCard.getByRole('button',{name:'Edit opportunity',exact:true}).click();
    const form=opportunities.getByRole('form',{name:'Edit opportunity',exact:true});
    await form.getByLabel('Opportunity owner',{exact:true}).selectOption(thirdOwner);
    await form.getByLabel('Stage',{exact:true}).selectOption('negotiation');
    const updated=saved(operator,'PUT');
    await form.getByRole('button',{name:'Save opportunity',exact:true}).click();
    const changed=await read(await updated);
    expect(changed).toMatchObject({id:trial.id,owner_membership_id:thirdOwner,stage:'negotiation',version:2});
    await operator.reload();
    await expect(trialCard).toContainText('Negotiation');
    await expect(opportunities.locator('article').filter({hasText:'Annual supply agreement'})).toContainText('USD · Qualified');
    const ledger=await read(await request.get(`${base}/accounts/${account.id}/opportunities`,{headers:auth('viewer')}));
    expect(ledger.total).toBe(2);
    expect(ledger.items.find((row:{id:string})=>row.id===annual.id)).toEqual(annual);

    await signInWorkbench(viewer,true,'viewer',accountPath);
    await expect(viewer.getByRole('heading',{name:'May trial shipment',exact:true})).toBeVisible();
    await expect(viewer.getByRole('button',{name:/^(New|Edit) opportunity$/})).toHaveCount(0);
    await expect(viewer.getByRole('link',{name:'Open prospect',exact:true})).toHaveAttribute('href',new RegExp(`buyer=${buyer}$`));
    await viewer.getByRole('combobox',{name:'Project',exact:true}).selectOption(leadProject);
    await expect(viewer).toHaveURL(url=>url.searchParams.get('project')===leadProject&&!url.searchParams.has('account'));
    await expect(viewer.getByText('No prospects have been linked to accounts in this project.',{exact:true})).toBeVisible();
    await expect.poll(()=>operator.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }finally{
    await Promise.allSettled([operatorContext.close(),viewerContext.close()]);
  }
});
