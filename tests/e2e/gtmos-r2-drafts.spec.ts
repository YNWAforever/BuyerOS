import {expect,test} from '@playwright/test';
import {project,signInWorkbench,workspace} from './fixtures/workbench-auth';

const buyer='e2000000-0000-4000-8000-000000000001';
const draftId='ec000000-0000-4000-8000-000000000001';
const draftPath=`/v1/workspaces/${workspace}/drafts/${draftId}`;
const generatePath=`/v1/workspaces/${workspace}/projects/${project}/drafts`;

test.use({viewport:{width:390,height:844}});

test('a follow-up template language leaves the original draft clean and keeps its exact revision open',async({page,request})=>{
  test.setTimeout(60_000);
  const readDraft=async()=>{
    const response=await request.get(`http://127.0.0.1:8000${draftPath}`,{headers:{Authorization:'Bearer fixture-access'}});
    expect(response.status(),await response.text()).toBe(200);
    return (await response.json()).data;
  };
  const original=await readDraft();
  expect(original.language).toBe('en');
  await signInWorkbench(page,true,'access',`/app/outreach?workspace=${workspace}&project=${project}&draft=${draftId}`);
  const editor=page.getByRole('region',{name:'Open draft',exact:true});
  const language=editor.getByRole('combobox',{name:'Language',exact:true});
  const save=editor.getByRole('button',{name:'Save revision',exact:true});
  const prepare=page.getByRole('region',{name:'Prepare grounded draft',exact:true});
  const template=prepare.getByRole('combobox',{name:'Template language',exact:true});
  const revisionUpdates:string[]=[];
  page.on('request',req=>{
    if(req.method()==='PATCH'&&new URL(req.url()).pathname===draftPath)revisionUpdates.push(req.url());
  });
  await editor.getByRole('button',{name:'Prepare follow-up',exact:true}).click();
  await expect(prepare.getByText(`Follow-up: ${draftId}`,{exact:true})).toBeVisible();
  await expect(template).toHaveValue('en');
  await template.selectOption('zh-HK');
  await expect(language).toHaveValue('en');
  await expect(save).toBeDisabled();
  await expect(editor).not.toHaveAttribute('data-live-unsaved','true');

  await language.selectOption('zh-HK');
  await expect(save).toBeEnabled();
  await template.selectOption('en');
  await expect(language).toHaveValue('zh-HK');
  await expect(editor).toHaveAttribute('data-live-unsaved','true');
  await language.selectOption('en');
  await template.selectOption('zh-HK');
  await expect(save).toBeDisabled();

  const created=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===generatePath);
  await prepare.getByRole('button',{name:'Generate unaddressed draft',exact:true}).click();
  const response=await created;
  expect(response.status(),await response.text()).toBe(202);
  expect(response.request().postDataJSON()).toMatchObject({buyer_id:buyer,kind:'follow_up',parent_draft_id:draftId,language:'zh-HK',max_cost:{amount:'0.000000',currency:'USD'}});
  const {data:job}=await response.json();
  await expect(page).toHaveURL(url=>url.searchParams.get('draft')===draftId&&url.searchParams.get('draft_job')===job.id);
  await expect(page.getByRole('dialog',{name:'Unsaved draft changes',exact:true})).toHaveCount(0);
  await page.reload();
  await expect(language).toHaveValue('en');
  await expect(editor).toHaveAttribute('data-baseline-revision',original.revision_id);
  await expect(editor.getByRole('textbox',{name:'Subject',exact:true})).toHaveValue(original.subject);
  await expect(editor.getByRole('textbox',{name:'Body',exact:true})).toHaveValue(original.body);
  await expect(save).toBeDisabled();
  expect(revisionUpdates).toEqual([]);
  expect(await readDraft()).toMatchObject({id:draftId,language:'en',revision_id:original.revision_id,version:original.version,content_hash:original.content_hash});
});

test('Pending approvals opens the exact queued revision above sender setup',async({page,request})=>{
  test.setTimeout(75_000);
  const reviewDraftId='ec000000-0000-4000-8000-000000000002';
  const scope=`workspace=${workspace}&project=${project}`;
  const reviewer={Authorization:'Bearer fixture-reviewer'};
  const draftUrl=`http://127.0.0.1:8000/v1/workspaces/${workspace}/drafts/${reviewDraftId}`;
  async function readDraft(){
    const response=await request.get(draftUrl,{headers:reviewer});
    expect(response.ok(),await response.text()).toBe(true);
    return (await response.json()).data;
  }
  await signInWorkbench(page,true,'reviewer',`/app/outreach?${scope}&draft=${reviewDraftId}`);
  const preparation=page.getByRole('region',{name:'Lead preparations',exact:true});
  const list=page.getByRole('region',{name:'Draft list',exact:true});
  const sender=page.getByRole('region',{name:'Sender identity',exact:true});
  const comesBefore=async(first:typeof list,second:typeof list)=>{
    const [a,b]=await Promise.all([first.boundingBox(),second.boundingBox()]);
    expect(a).not.toBeNull();expect(b).not.toBeNull();expect(a!.y).toBeLessThan(b!.y);
  };
  await expect(list).toBeVisible();
  await comesBefore(preparation,list);
  await comesBefore(sender,list);
  await page.getByRole('button',{name:'Request exact review',exact:true}).click();
  await expect(page.getByRole('button',{name:'Approve exact revision',exact:true})).toBeVisible();
  const expected=await readDraft();
  expect(expected.status).toBe('review_requested');
  await page.goto(`/app/overview?${scope}`);
  const card=page.locator('[data-work-queue-kind="pending_approval"]');
  await expect(card.getByLabel('Count',{exact:true})).toHaveText('1');
  await card.getByRole('button',{name:'Open',exact:true}).click();
  await expect(page).toHaveURL(url=>url.pathname==='/app/outreach'&&url.searchParams.get('approval')==='pending'&&url.searchParams.get('project')===project);
  await expect(list.getByRole('heading',{name:'Pending approvals',exact:true})).toBeVisible();
  await expect(list.getByText(expected.subject,{exact:false})).toBeVisible();
  await expect(list.getByRole('button',{name:'Open draft',exact:true})).toHaveCount(1);
  await comesBefore(list,sender);
  await comesBefore(list,preparation);

  await page.reload();
  await list.getByRole('button',{name:'Open draft',exact:true}).click();
  await expect(page).toHaveURL(url=>url.searchParams.get('approval')==='pending'&&url.searchParams.get('draft')===reviewDraftId);
  const editor=page.getByRole('region',{name:'Open draft',exact:true});
  await expect(editor).toHaveAttribute('data-baseline-revision',expected.revision_id);
  await expect(editor.getByRole('textbox',{name:'Body',exact:true})).toHaveValue(expected.body);
  const approve=editor.getByRole('button',{name:'Approve exact revision',exact:true});
  await expect(approve).toBeDisabled();
  await editor.getByRole('checkbox',{name:/I confirm the exact recipient/}).check();
  await approve.click();
  await expect(list.getByText('No drafts awaiting approval.',{exact:true})).toBeVisible();
  expect(await readDraft()).toMatchObject({status:'approved',revision_id:expected.revision_id});
  const counts=await request.get('http://127.0.0.1:8000/fixture/approval-counts');
  expect(counts.ok()).toBe(true);
  expect(await counts.json()).toMatchObject({delivery_events:0});
});
