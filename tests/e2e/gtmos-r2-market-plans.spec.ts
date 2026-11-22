import {expect,test,type APIRequestContext} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {leadProject} from './fixtures/lead-workflow';
import {signInWorkbench,workspace} from './fixtures/workbench-auth';

const workspaceApi=`http://127.0.0.1:8000/v1/workspaces/${workspace}`;
const write=(actor:'access'|'reviewer')=>({Authorization:`Bearer fixture-${actor}`,'Idempotency-Key':randomUUID()});

async function createProject(request:APIRequestContext){
  const response=await request.post(`${workspaceApi}/projects`,{headers:write('access'),data:{
    name:'Market plan browser fixture',company_name:'Fixture Wholesale',offer:'Case-packed food for regional distributors',
    markets:['US'],language_preferences:['en'],
  }});
  expect(response.status(),await response.text()).toBe(201);
  const {data:project}=await response.json();
  const profileResponse=await request.post(`${workspaceApi}/projects/${project.id}/icp-versions`,{headers:write('access'),data:{
    basis_offer_revision:project.offer_revision,markets:['US'],buyer_types:['distributor'],languages:['en'],
    offer_facts:[{id:randomUUID(),field:'product',value:'Case-packed food',provenance:'user_entered',approved:false}],
    requirements:[{id:randomUUID(),text:'Distributes packaged food to local wholesalers',category:'must',hard_exclusion:false}],
  }});
  expect(profileResponse.status(),await profileResponse.text()).toBe(201);
  const {data:profile}=await profileResponse.json();
  const approval=await request.post(`${workspaceApi}/icp-versions/${profile.id}/approve`,{
    headers:{...write('reviewer'),'If-Match':`"${profile.number}"`},
    data:{expected_project_version:project.version,content_hash:profile.content_hash,confirmation:true},
  });
  expect(approval.status(),await approval.text()).toBe(200);
  return project.id as string;
}

test('a mobile market plan pins the approved offer and protects a newer decision',async({page,browser,request,baseURL})=>{
  test.setTimeout(95_000);
  await page.setViewportSize({width:390,height:844});
  page.setDefaultTimeout(12_000);
  const project=await createProject(request);
  const scope=`workspace=${workspace}&project=${project}`;
  const endpoint=`${workspaceApi}/projects/${project}/commercial/market-plans`;
  await signInWorkbench(page,false,'access',`/app/market-plans?${scope}`);
  await expect(page.getByRole('combobox',{name:'Project',exact:true})).toHaveValue(project);
  const list=page.getByRole('region',{name:'Market plans',exact:true});
  await list.getByRole('button',{name:'New market plan',exact:true}).click();
  const form=page.getByRole('form',{name:'New market plan',exact:true});
  await expect(form.getByLabel('Plan name',{exact:true})).toBeFocused();
  await expect(form.getByText('Reviewed profile v1 · Offer revision 1',{exact:true})).toBeVisible();
  await form.getByLabel('Plan name',{exact:true}).fill('US regional wholesale trial');
  await form.getByLabel('Target segment',{exact:true}).fill('Regional wholesalers');
  await form.getByRole('combobox',{name:'Route to market',exact:true}).selectOption('distributor');
  await form.getByRole('combobox',{name:'Target measure',exact:true}).selectOption('paid_trials');
  await form.getByLabel('Target count',{exact:true}).fill('3');
  await form.getByLabel('Currency code',{exact:true}).fill('USD');
  await form.getByLabel('Next review',{exact:true}).fill('2026-12-04');
  await form.getByLabel('Price assumptions',{exact:true}).fill('Compare two carton sizes.');
  await form.getByLabel('Decision notes',{exact:true}).fill('Test distributor terms before committing spend.');
  const created=page.waitForResponse(response=>response.url().endsWith('/commercial/market-plans')&&response.request().method()==='POST');
  await form.getByRole('button',{name:'Save market plan',exact:true}).click();
  const saved=await created;
  expect(saved.status(),await saved.text()).toBe(201);
  const input=saved.request().postDataJSON();
  const {data:plan}=await saved.json();
  expect(plan).toMatchObject({market:'US',profile_number:1,offer_revision:1,version:1,
    target_measure:'paid_trials',target_count:3,next_review_on:'2026-12-04'});
  await expect(page).toHaveURL(url=>url.searchParams.get('plan')===plan.id);
  const detail=page.getByRole('region',{name:'Market plan',exact:true});
  await expect(detail.getByText('3 Paid trials',{exact:true})).toBeVisible();
  await expect(detail.getByRole('link',{name:'Reviewed profile v1',exact:true})).toHaveAttribute('href',new RegExp(`review=1&profile=${plan.profile_id}$`));
  await detail.getByRole('button',{name:'Edit market plan',exact:true}).click();
  const edit=page.getByRole('form',{name:'Edit market plan',exact:true});
  await edit.getByLabel('Target count',{exact:true}).fill('7');
  const {market,profile_id,profile_hash,offer_revision,...mutable}=input;
  expect({market,profile_id,profile_hash,offer_revision}).toEqual({
    market:plan.market,profile_id:plan.profile_id,profile_hash:plan.profile_hash,offer_revision:plan.offer_revision,
  });
  const fromAnotherEditor=await request.put(`${endpoint}/${plan.id}`,{headers:{...write('access'),
    'If-Match':'"1"'},data:{...mutable,target_measure:'accounts_assessed',target_count:12}});
  expect(fromAnotherEditor.status(),await fromAnotherEditor.text()).toBe(200);
  const conflict=page.waitForResponse(response=>response.url().endsWith(`/commercial/market-plans/${plan.id}`)&&response.request().method()==='PUT');
  await edit.getByRole('button',{name:'Save market plan',exact:true}).click();
  expect((await conflict).status()).toBe(412);
  await expect(edit.getByRole('alert')).toBeVisible();
  await expect(edit.getByLabel('Target count',{exact:true})).toHaveValue('7');
  await edit.getByRole('button',{name:'Reload market plans',exact:true}).click();
  await expect(detail.getByText('12 Accounts assessed',{exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  const viewer=await browser.newContext({baseURL,viewport:{width:390,height:844}});
  try{
    const readOnly=await viewer.newPage();
    await signInWorkbench(readOnly,false,'viewer',`/app/market-plans?${scope}&plan=${plan.id}`);
    await expect(readOnly.getByRole('heading',{name:plan.name,exact:true})).toBeVisible();
    await expect(readOnly.getByRole('button',{name:/^(New|Edit) market plan$/})).toHaveCount(0);
    await readOnly.getByRole('combobox',{name:'Project',exact:true}).selectOption(leadProject);
    await expect(readOnly).toHaveURL(url=>url.searchParams.get('project')===leadProject&&!url.searchParams.has('plan'));
    await expect(readOnly.getByText('No market plans yet.',{exact:true})).toBeVisible();
    await expect(readOnly.getByRole('heading',{name:plan.name,exact:true})).toHaveCount(0);
  }finally{await viewer.close();}
});
