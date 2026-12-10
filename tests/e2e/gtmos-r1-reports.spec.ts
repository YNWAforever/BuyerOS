import {expect,test} from '@playwright/test';
import {leadProject,resetLead} from './fixtures/lead-workflow';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const buyerOne='e2000000-0000-4000-8000-000000000001';
const buyerTwo='e2000000-0000-4000-8000-000000000002';
const scope=`workspace=${workspace}&project=${project}`;
const savedAt='2026-10-20T11:00:00Z';
const id=(number:number)=>`e5500000-0000-4000-8000-${String(number).padStart(12,'0')}`;
const output=(number:number,summary:string,revision=1)=>({
  id:id(number),revision,saved_at:savedAt,visibility:'project',kind:'research_report',availability:'available',
  content:{summary,findings:[],unknowns:[],opportunities:[],concerns:[]},citations:[],dependencies:[],native_refs:[],
});
const envelope=(data:unknown)=>({data,data_mode:'live',request_id:'report-browser-fixture'});

test('find a report beyond the first 50, open its linked buyer, and switch projects from a pinned revision',async({page,request})=>{
  test.setTimeout(65_000);
  await page.setViewportSize({width:390,height:844});
  await resetLead(request);
  const created=await request.post(`http://127.0.0.1:8000/v1/workspaces/${workspace}/projects/${project}/lists`,{
    headers:{Authorization:'Bearer fixture-admin','Idempotency-Key':`report-list-${crypto.randomUUID()}`},data:{name:`Report shortlist ${Date.now()}`},
  });
  expect(created.status(),await created.text()).toBe(201);
  const listId=(await created.json()).data.id;
  const first=Array.from({length:50},(_,index)=>output(index+1,`Market brief ${index+1}`));
  const latest={...output(51,'United Kingdom distributor research',2),native_refs:[
    {surface:'buyer',id:buyerOne,revision:1},{surface:'buyer',id:buyerTwo,revision:1},{surface:'list',id:listId,revision:1},
  ]};
  const original={...output(51,'Original distributor research',1),native_refs:latest.native_refs};
  const groups=new Map<string,(typeof latest|ReturnType<typeof output>)[]>([
    [project,[...first,latest]],[leadProject,[output(52,'Second project report')]],
  ]);
  const activePath=`/app/documents/${latest.id}/versions/2`;
  const outputReads:{project:string;path:string;offset:number}[]=[];
  let failPage=true;
  await page.route(/\/sales-outputs(?:[/?]|$)/,route=>{
    const url=new URL(route.request().url()),parts=url.pathname.split('/');
    const projectId=parts[5],path=parts.slice(7).join('/'),offset=Number(url.searchParams.get('offset')??0);
    outputReads.push({project:projectId,path,offset});
    const options=groups.get(projectId)??[];
    const notFound=()=>route.fulfill({status:404,json:{code:'NOT_FOUND',message:'Output unavailable',request_id:'fixture-miss'}});
    if(!path){
      const limit=Number(url.searchParams.get('limit')??50);
      if(projectId===project&&offset===20&&failPage){
        failPage=false;
        return route.fulfill({status:503,json:{code:'TEMPORARY_UNAVAILABLE',message:'Fixture read interruption',retryable:true,request_id:'fixture-failure'}});
      }
      return route.fulfill({json:envelope({items:options.slice(offset,offset+limit),total:options.length,offset,limit})});
    }
    if(projectId!==project||parts[7]!==latest.id)return notFound();
    if(parts[8]==='permissions')return route.fulfill({json:envelope({can_edit:true})});
    if(parts[8]==='versions'&&!parts[9])return route.fulfill({json:envelope({outputs:[latest,original],total:2})});
    return route.fulfill({json:envelope(parts[9]==='1'?original:latest)});
  });
  let releaseCapability=()=>{};
  const capabilityHeld=new Promise<void>(resolve=>{releaseCapability=resolve;});
  await page.route(`**/projects/${project}/sales-tasks/capability`,async route=>{
    await capabilityHeld;
    await route.continue();
  });
  const snapshots:unknown[]=[];
  page.on('request',outgoing=>{
    if(outgoing.method()==='POST'&&outgoing.url().endsWith('/buyer-snapshots'))snapshots.push(outgoing.postDataJSON());
  });
  await signInWorkbench(page,true,'access',`/app/documents?${scope}`);
  const reports=page.getByRole('region',{name:'Saved reports',exact:true});
  await expect(reports.getByText('Reports 1–20 of 51',{exact:true})).toBeVisible();
  const next=reports.getByRole('button',{name:'Next reports',exact:true});
  await next.click();
  await expect(reports.getByRole('alert')).toBeVisible();
  await expect(reports.getByText('No saved reports.',{exact:true})).toHaveCount(0);
  releaseCapability();
  await expect(page.getByRole('button',{name:'Search project',exact:true})).toBeVisible();
  await reports.getByRole('button',{name:'Retry loading',exact:true}).click();
  await expect(reports.getByText('Reports 21–40 of 51',{exact:true})).toBeVisible();
  await next.click();
  await expect(reports.getByText('Reports 41–51 of 51',{exact:true})).toBeVisible();
  await expect(next).toBeDisabled();
  const final=reports.getByRole('button',{name:/^United Kingdom distributor research Revision 2/});
  await expect(final.locator('time')).toHaveAttribute('datetime',savedAt);
  await expect(final).toContainText('Oct 20, 2026');
  await final.click();
  await expect(page).toHaveURL(url=>url.pathname===activePath&&url.searchParams.get('project')===project);
  await expect(reports.getByRole('heading',{name:'United Kingdom distributor research',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/^Open Buyer Fixture 02/})).toBeVisible();
  await reports.locator('summary').filter({hasText:/^Save to buyer$/}).click();
  const target=reports.getByRole('combobox',{name:'Buyer',exact:true});
  await expect(target.locator(`option[value="${buyerOne}"]`)).toContainText('Buyer Fixture 01');
  await expect(target.locator(`option[value="${buyerTwo}"]`)).toContainText('Buyer Fixture 02');
  await page.getByRole('button',{name:/^Open Buyer Fixture 01/}).click();
  await expect(page.getByRole('dialog',{name:'Buyer details: Buyer Fixture 01',exact:true})).toBeVisible();
  await page.goto(`${activePath}?${scope}`);
  await reports.getByRole('button',{name:'Open list',exact:true}).click();
  await expect(page).toHaveURL(url=>url.pathname==='/app/discover'&&url.searchParams.get('list_id')===listId);
  await expect.poll(()=>snapshots.some(body=>JSON.stringify(body).includes(listId))).toBe(true);

  await page.goto(`${activePath}?${scope}`);
  await reports.getByRole('combobox',{name:'Revision',exact:true}).selectOption('1');
  await expect(reports.getByRole('heading',{name:'Original distributor research',exact:true})).toBeVisible();
  const beforeSwitch=outputReads.length;
  await page.getByRole('combobox',{name:'Project',exact:true}).selectOption(leadProject);
  await expect(page).toHaveURL(url=>url.pathname==='/app/documents'&&url.searchParams.get('project')===leadProject);
  await expect(page.getByRole('heading',{name:'Documents',exact:true})).toBeVisible();
  await page.setViewportSize({width:1280,height:844});
  await expect(page.locator('.live-breadcrumb')).toBeVisible();
  await expect(page.locator('.live-breadcrumb')).toContainText('Lead workflow fixture');
  await expect(page.locator('.live-breadcrumb')).toContainText('Documents');
  await expect(reports.getByRole('button',{name:/^Second project report Revision 1/})).toBeVisible();
  await expect(reports.getByText('Reports 1–1 of 1',{exact:true})).toBeVisible();
  await expect(reports.getByRole('alert')).toHaveCount(0);
  expect(outputReads.slice(beforeSwitch).filter(read=>read.project===leadProject)).toEqual([{project:leadProject,path:'',offset:0}]);
  expect(outputReads.filter(read=>read.project===project&&!read.path).slice(0,4).map(read=>read.offset)).toEqual([0,20,20,40]);
});
