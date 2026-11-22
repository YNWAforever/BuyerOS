import {expect,test} from '@playwright/test';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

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
  const name='Second business unit project';
  const created=await request.post(`${api}/projects`,{headers:write(),data:{name,company_name:'Fixture supplier',
    offer:'Synthetic trial order',markets:['US'],language_preferences:['en']}});
  expect(created.status(),await created.text()).toBe(201);
  const other=(await created.json()).data.id as string;
  await grant(direct,0,true);
  await assign(project,direct);
  await assign(other,distribution);
  const bookmark=`/app/accounts?workspace=${workspace}&project=${project}`;
  await signInWorkbench(page,true,'access',bookmark);
  const picker=page.getByRole('combobox',{name:'Project',exact:true});
  await expect(picker.getByRole('option',{name:'Buyer Fixture Project',exact:true})).toHaveCount(1);
  await expect(picker.getByRole('option',{name:'Lead workflow fixture',exact:true})).toHaveCount(1);
  await expect(picker.getByRole('option',{name,exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Accounts',exact:true})).toBeVisible();
  await grant(direct,1,false);
  const revoked=await request.get(`${api}/projects/${project}/commercial/accounts`,{headers:operator});
  expect(revoked.status()).toBe(404);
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
  await page.goto(bookmark);
  await expect(picker).toHaveValue(project);
  await expect(page.getByRole('region',{name:'Accounts',exact:true})).toBeVisible();
});
