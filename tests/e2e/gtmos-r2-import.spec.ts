import {expect,test,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const prospectUrl=`/app/discover?workspace=${workspace}&project=${project}`;
const path=`/v1/workspaces/${workspace}/projects/${project}/buyer-imports`;
const buyerOne='e2000000-0000-4000-8000-000000000001';
const buyerThree='e2000000-0000-4000-8000-000000000003';
const csv=(name:string,content:string|Buffer)=>({name,mimeType:'text/csv',buffer:Buffer.from(content)});
const openImport=(page:Page)=>page.getByText('Import buyers from Excel or CSV',{exact:true});
const filePicker=(page:Page)=>page.getByLabel('Buyer spreadsheet',{exact:true});
const previewButton=(page:Page)=>page.getByRole('button',{name:'Preview import',exact:true});
const previewResponse=(page:Page)=>page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===`${path}/preview`);

test.use({viewport:{width:390,height:844}});

test('a company-only download previews the same buyer set and bad files explain what to fix',async({page})=>{
  test.setTimeout(60_000);
  await signInWorkbench(page,true,'access',prospectUrl);
  await page.getByRole('checkbox',{name:'Select Buyer Fixture 01',exact:true}).check();
  await page.getByRole('checkbox',{name:'Select Buyer Fixture 03',exact:true}).check();
  const exportPanel=page.getByRole('region',{name:'Authorized export',exact:true});
  await exportPanel.getByRole('button',{name:'Prepare export',exact:true}).click();
  const downloaded=page.waitForEvent('download');
  await exportPanel.getByRole('button',{name:'Download CSV',exact:true}).click();
  const file=await downloaded;
  const bytes=await readFile((await file.path())!);
  expect(bytes.toString()).not.toContain('contact_value');

  await openImport(page).click();
  await filePicker(page).setInputFiles(csv(file.suggestedFilename(),bytes));
  const preview=previewResponse(page);
  await previewButton(page).click();
  const response=await preview;
  expect(response.status(),await response.text()).toBe(201);
  const {data}=await response.json();
  expect(data.rows.map((row:{name:string;status:string;duplicate_buyer_id:string})=>({name:row.name,status:row.status,id:row.duplicate_buyer_id}))).toEqual([
    {name:'Buyer Fixture 01',status:'duplicate',id:buyerOne},{name:'Buyer Fixture 03',status:'duplicate',id:buyerThree},
  ]);
  const table=page.getByRole('region',{name:'Import preview rows',exact:true});
  await expect(table.getByRole('row').filter({hasText:'Buyer Fixture 01'})).toContainText('duplicate');
  await expect(table.getByRole('row').filter({hasText:'Buyer Fixture 03'})).toContainText('duplicate');
  await expect(page.getByRole('button',{name:'Confirm buyer import',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Choose another file',exact:true}).click();

  await filePicker(page).setInputFiles(csv('missing-company.csv','Website,Notes\nhttps://fixture.example.test,Example\n'));
  await previewButton(page).click();
  await expect(page.getByRole('alert').filter({hasText:'a Company or Company / trading name header is required'})).toContainText('Request ID:');
  await filePicker(page).setInputFiles(csv('wrong-columns.csv','Company,Notes\nAtlas,"First line\nsecond line"\nShort row\n'));
  await previewButton(page).click();
  await expect(page.getByRole('alert').filter({hasText:'row 4 has a different number of columns'})).toContainText('Request ID:');
});

test('an import link from another creator clears after lookup and accepts a fresh file',async({page,request})=>{
  test.setTimeout(60_000);
  const created=await request.post(`http://127.0.0.1:8000${path}/preview`,{
    headers:{Authorization:'Bearer fixture-admin','Idempotency-Key':crypto.randomUUID()},
    multipart:{file:csv('admin-preview.csv','Company\nAdmin Preview Fixture\n')},
  });
  expect(created.status(),await created.text()).toBe(201);
  const {data:foreign}=await created.json();
  const lookups:number[]=[];
  page.on('response',response=>{
    if(response.request().method()==='GET'&&new URL(response.url()).pathname===`${path}/${foreign.id}`)lookups.push(response.status());
  });
  await signInWorkbench(page,true,'access',`${prospectUrl}&buyer_import=${foreign.id}&buyer_import_project=${project}`);
  await expect(page.getByRole('alert').filter({hasText:'This import preview is unavailable. Choose a file to start a new import.'})).toBeVisible();
  await expect(page).toHaveURL(url=>!url.searchParams.has('buyer_import')&&!url.searchParams.has('buyer_import_project'));
  await expect(filePicker(page)).toBeEnabled();
  await expect(page.getByRole('button',{name:'Check import status',exact:true})).toHaveCount(0);
  await filePicker(page).setInputFiles(csv('fresh.csv','Company,Website\nAtlas Trading,https://atlas-hk.example\nAtlas Trading,https://atlas-uk.example\n'));
  const preview=previewResponse(page);
  await previewButton(page).click();
  const response=await preview;
  expect(response.status(),await response.text()).toBe(201);
  const {data}=await response.json();
  expect(data.id).not.toBe(foreign.id);
  expect(data.rows.map((row:{normalized_domain:string;status:string})=>[row.normalized_domain,row.status])).toEqual([
    ['atlas-hk.example','ready'],['atlas-uk.example','ready'],
  ]);
  await expect(page.getByRole('region',{name:'Import preview rows',exact:true})).toBeVisible();
  expect(lookups).toEqual([404]);
  const original=await request.get(`http://127.0.0.1:8000${path}/${foreign.id}`,{headers:{Authorization:'Bearer fixture-admin'}});
  expect(original.status()).toBe(200);
  expect((await original.json()).data.preview_digest).toBe(foreign.preview_digest);
});
