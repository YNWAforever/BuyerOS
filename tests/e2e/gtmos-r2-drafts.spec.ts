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
