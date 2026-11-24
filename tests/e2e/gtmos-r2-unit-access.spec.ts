import {expect,test} from '@playwright/test';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';
import {leadProject} from './fixtures/lead-workflow';

const api=`http://127.0.0.1:8000/v1/workspaces/${workspace}`;
const operatorMembership='e0000000-0000-4000-8000-000000000003';
const admin={Authorization:'Bearer fixture-admin'};
const operator={Authorization:'Bearer fixture-access'};
const write=()=>({...admin,'Idempotency-Key':crypto.randomUUID()});

test('unit scope filters the project picker and a revoked bookmark can reopen only after a reviewed grant',async({page,request})=>{
  test.skip(process.env.BUYEROS_E2E_UNIT_ACCESS!=='1','Requires the disposable business-unit access fixture');
  test.setTimeout(90_000);
  await page.setViewportSize({width:390,height:844});
  async function unit(name:string){
    const response=await request.post(`${api}/business-units`,{headers:write(),data:{name,reason:'Review fixture rollout scope.'}});
    expect(response.status(),await response.text()).toBe(201);
    return (await response.json()).data.id as string;
  }
  async function assign(projectId:string,unitId:string){
    const path=`${api}/projects/${projectId}/business-unit-reviews`;
    const current=await request.get(path,{headers:admin});
    expect(current.ok(),await current.text()).toBe(true);
    const {version,project_version}=(await current.json()).data;
    const response=await request.post(path,{headers:write(),data:{expected_version:version,project_version,
      unit_id:unitId,reason:'Approve the disposable project assignment.'}});
    expect(response.status(),await response.text()).toBe(201);
  }
  async function grant(unitId:string,version:number,active:boolean){
    const response=await request.put(`${api}/business-units/${unitId}/planned-grants/${operatorMembership}`,{headers:write(),
      data:{expected_version:version,membership_version:1,active,reason:'Review the operator fixture grant.'}});
    expect(response.status(),await response.text()).toBe(201);
  }
  const direct=await unit(`Direct ${crypto.randomUUID().slice(0,8)}`);
  const distribution=await unit(`Distribution ${crypto.randomUUID().slice(0,8)}`);
  async function createProject(name:string){
    const created=await request.post(`${api}/projects`,{headers:write(),data:{name,company_name:'Fixture supplier',
      offer:'Synthetic trial order',markets:['US'],language_preferences:['en']}});
    expect(created.status(),await created.text()).toBe(201);
    return (await created.json()).data.id as string;
  }
  const name='Second business unit project';
  const other=await createProject(name), sibling=await createProject('Direct pilot');
  await grant(direct,0,true);
  await assign(project,direct);
  await assign(other,distribution);
  await assign(sibling,direct);
  const bookmark=`/app/accounts?workspace=${workspace}&project=${project}`;
  await signInWorkbench(page,true,'access',`${bookmark}&contact_job=${crypto.randomUUID()}`);
  const picker=page.getByRole('combobox',{name:'Project',exact:true});
  await expect(picker.getByRole('option',{name:'Buyer Fixture Project',exact:true})).toHaveCount(1);
  const unitPicker=page.getByRole('combobox',{name:'Business unit',exact:true});
  await expect(unitPicker).toHaveValue(direct);
  await expect(unitPicker.locator(`option[value="${distribution}"]`)).toHaveCount(0);
  await expect(picker.getByRole('option',{name:'Lead workflow fixture',exact:true})).toHaveCount(0);
  await picker.selectOption(sibling);
  await expect(page).toHaveURL(url=>url.searchParams.get('project')===sibling&&!url.searchParams.has('contact_job'));
  await unitPicker.selectOption({label:'Unassigned projects'});
  await expect(picker.getByRole('option',{name:'Direct pilot',exact:true})).toHaveCount(0);
  await picker.selectOption(leadProject);
  await expect(page).toHaveURL(url=>url.searchParams.get('project')===leadProject);
  await unitPicker.selectOption(direct);
  await expect(picker).toHaveValue(project);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await expect(picker.getByRole('option',{name,exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Accounts',exact:true})).toBeVisible();
  await grant(direct,1,false);
  const revoked=await request.get(`${api}/projects/${project}/commercial/accounts`,{headers:operator});
  expect(revoked.status()).toBe(404);
  await page.getByRole('button',{name:'Search project',exact:true}).click();
  await page.getByRole('searchbox',{name:'Search by name or reference'}).fill('Fixture');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await expect(picker).toHaveValue('');
  await expect(unitPicker).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Accounts',exact:true})).toHaveCount(0);
  let releaseList!:()=>void,listRequested=false;
  const waitForList=new Promise<void>(resolve=>{releaseList=resolve;});
  const projectsPath=(url:URL)=>url.pathname===`/v1/workspaces/${workspace}/projects`;
  await page.route(projectsPath,async route=>{listRequested=true;await waitForList;await route.continue();});
  try{
    await page.goto(bookmark);
    await expect.poll(()=>listRequested).toBe(true);
    await expect(page.getByRole('region',{name:'Accounts',exact:true})).toHaveCount(0);
    await expect(picker.getByRole('option',{name:'Buyer Fixture Project',exact:true})).toHaveCount(0);
  }finally{releaseList();}
  await page.unroute(projectsPath);
  await expect(picker.getByRole('option',{name:'Lead workflow fixture',exact:true})).toBeAttached();
  await expect(picker.getByRole('option',{name:'Buyer Fixture Project',exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Accounts',exact:true})).toHaveCount(0);
  await grant(direct,2,true);
  await page.getByRole('button',{name:'Check access again',exact:true}).click();
  await expect(unitPicker).toHaveValue(direct);
  await expect(picker).toHaveValue(project);
  await expect(page.getByRole('region',{name:'Accounts',exact:true})).toBeVisible();
});

test('saving a reviewed assignment refreshes the project selector for the administrator',async({page,request})=>{
  test.skip(process.env.BUYEROS_E2E_UNIT_ACCESS!=='1','Requires the disposable business-unit access fixture');
  const name=`Assignment ${crypto.randomUUID().slice(0,8)}`;
  const projectResponse=await request.post(`${api}/projects`,{headers:write(),data:{name,company_name:'Fixture supplier',
    offer:'Synthetic pilot',markets:['US'],language_preferences:['en']}});
  expect(projectResponse.status(),await projectResponse.text()).toBe(201);
  const projectId=(await projectResponse.json()).data.id as string;
  const created=await request.post(`${api}/business-units`,{headers:write(),data:{name,reason:'Review fixture assignment.'}});
  expect(created.status(),await created.text()).toBe(201);
  await signInWorkbench(page,false,'admin',`/app/settings?workspace=${workspace}&project=${projectId}`);
  const picker=page.getByRole('combobox',{name:'Project',exact:true});
  await expect(picker).toHaveValue(projectId);
  await page.getByText('Business unit planning',{exact:true}).click();
  const panel=page.getByRole('region',{name:'Business unit planning',exact:true});
  await expect(panel.getByText('Assigning a project limits access to members with a current grant for that unit.',{exact:true})).toBeVisible();
  await panel.getByRole('listitem').filter({hasText:name}).getByRole('button',{name:'Review project assignment'}).click();
  const form=panel.getByRole('form',{name:'Review project assignment'});
  await form.getByLabel('Reason',{exact:true}).fill('Reviewed the pilot assignment.');
  await form.getByRole('button',{name:'Save assignment review'}).click();
  await expect(picker).toHaveValue('');
  await expect(picker.getByRole('option',{name,exact:true})).toHaveCount(0);
  await expect(page.getByText('Project not found (404)',{exact:true})).toBeVisible();
});
