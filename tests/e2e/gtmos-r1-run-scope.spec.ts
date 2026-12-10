import {expect,test} from '@playwright/test';
import {leadProject,resetLead} from './fixtures/lead-workflow';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const buyerOne='e2000000-0000-4000-8000-000000000001';
const buyerTwo='e2000000-0000-4000-8000-000000000002';
const runOne='e9710000-0000-4000-8000-000000000001';
const runTwo='e9710000-0000-4000-8000-000000000002';
const emptyRun='e9710000-0000-4000-8000-000000000003';
const api=`http://127.0.0.1:8000/v1/workspaces/${workspace}`;
const scope=`workspace=${workspace}&project=${project}`;
const route=`/app/discover/${runOne}`;

test('committed buyers match the original run and never widen an invalid or filtered scope',async({page,request})=>{
  test.setTimeout(65_000);
  await resetLead(request);
  const headers={Authorization:'Bearer fixture-reviewer'};
  const createSnapshot=(runId:string,projectId=project as string)=>request.post(`${api}/projects/${projectId}/buyer-snapshots`,{
    headers:{...headers,'Idempotency-Key':crypto.randomUUID()},
    data:{filters:{run_id:runId},sort:'name_asc',requested_limit:24},
  });
  async function buyerIds(runId:string){
    const snapshot=await createSnapshot(runId);
    expect(snapshot.status(),await snapshot.text()).toBe(201);
    const saved=(await snapshot.json()).data;
    const rows=await request.get(`${api}/projects/${project}/buyers`,{params:{snapshot_id:saved.id,offset:0,limit:12},headers});
    expect(rows.status(),await rows.text()).toBe(200);
    const data=(await rows.json()).data;
    expect(data.total).toBe(saved.total);
    return data.items.map((item:{id:string})=>item.id);
  }
  const run=await request.get(`${api}/runs/${runOne}`,{headers});
  expect(run.status(),await run.text()).toBe(200);
  expect((await run.json()).data).toMatchObject({company_count:1,raw_count:3,project_id:project});
  expect(await buyerIds(runOne)).toEqual([buyerOne]);
  expect(await buyerIds(runTwo)).toEqual([buyerTwo]);
  expect(await buyerIds(emptyRun)).toEqual([]);
  expect((await createSnapshot(runOne,leadProject)).status()).toBe(404);
  expect((await createSnapshot('e9710000-0000-4000-8000-000000000009')).status()).toBe(404);
  expect((await createSnapshot('invalid-run')).status()).toBe(422);

  await page.setViewportSize({width:390,height:844});
  const filters:({run_id?:string;q?:string}|undefined)[]=[];
  page.on('request',req=>{
    if(req.method()==='POST'&&req.url().endsWith('/buyer-snapshots'))filters.push(req.postDataJSON().filters);
  });
  await signInWorkbench(page,true,'reviewer',`${route}?${scope}`);
  const runs=page.getByRole('region',{name:'Research runs',exact:true});
  await expect(runs.getByText(/Actual yield: 1 \/ 1/)).toBeVisible();
  await runs.getByRole('button',{name:'Review committed buyers',exact:true}).click();
  await expect(page).toHaveURL(url=>url.pathname==='/app/discover'&&url.searchParams.get('run_id')===runOne);
  const results=page.getByRole('region',{name:'Buyer results',exact:true});
  await expect(results.getByRole('heading',{name:'Buyers from this research run',exact:true})).toBeVisible();
  const rows=results.locator('.live-buyer-row');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Buyer Fixture 01');
  await results.getByRole('button',{name:'Select all filtered',exact:true}).click();
  await expect(results.getByText('1 selected across this snapshot',{exact:true})).toBeVisible();

  await results.getByLabel('Search buyers',{exact:true}).fill('Buyer Fixture 02');
  await results.getByRole('button',{name:'Apply filters',exact:true}).click();
  await expect(results.getByText('No buyers in this snapshot.',{exact:true})).toBeVisible();
  await page.reload();
  await expect(results.getByText('No buyers in this snapshot.',{exact:true})).toBeVisible();
  expect(filters.some(filter=>filter?.run_id===runOne&&filter.q==='Buyer Fixture 02')).toBe(true);
  expect(filters.every(filter=>filter?.run_id===runOne)).toBe(true);

  await results.getByRole('link',{name:'Back to research run',exact:true}).click();
  await expect(page).toHaveURL(url=>url.pathname===route);
  await expect(runs.getByText(/Actual yield: 1 \/ 1/)).toBeVisible();
  await page.goto(`/app/discover?${scope}&run_id=${runOne}&buyer=${buyerTwo}`);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Buyer Fixture 01');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await results.getByRole('button',{name:'Clear run filter',exact:true}).click();
  await expect(rows).toHaveCount(12);
  await expect(page).toHaveURL(url=>!url.searchParams.has('run_id')&&!url.searchParams.has('buyer'));
});
