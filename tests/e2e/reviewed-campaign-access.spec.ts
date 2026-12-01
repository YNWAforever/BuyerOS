import {expect,test} from '@playwright/test';
import {entry,leadProject,signInLead} from './fixtures/lead-workflow';
import {project as otherProject} from './fixtures/workbench-auth';

const label='Email campaigns';
const source='/app/outreach?source_preparation=e5000000-0000-4000-8000-000000000001&source_revision=e5000000-0000-4000-8000-000000000002';

test('viewer follows a copied campaign source without creating a draft',async({page})=>{
  await signInLead(page,source,'viewer');
  const editor=page.getByRole('region',{name:label,exact:true});
  await expect(editor.getByRole('button',{name:'Save draft'})).toHaveCount(0);
  await expect(editor.getByRole('alert')).toBeVisible();
  await editor.getByRole('link',{name:'Choose a preparation'}).click();
  await expect(page).toHaveURL(/#outreach-preparations$/);
});

test('empty catalog and a project switch during a library read leave usable navigation',async({page})=>{
  const library=`**/projects/${leadProject}/email-campaigns`;
  await page.route(library,async route=>{
    const response=await route.fetch();expect(response.ok()).toBe(true);
    const payload=await response.json();
    await route.fulfill({response,json:{...payload,data:{...payload.data,audiences:[],templates:[],senders:[]}}});
  });
  await signInLead(page,'/app/outreach','access');
  const editor=page.getByRole('region',{name:label,exact:true});
  await expect(editor.getByRole('alert')).toContainText('Campaign setup incomplete');
  await expect(editor.getByRole('button',{name:'Save draft'})).toHaveCount(0);
  await page.unroute(library);
  let release!:()=>void;
  const held=new Promise<void>(done=>{release=done;});
  await page.route(library,async route=>{const response=await route.fetch();await held;await route.fulfill({response}).catch(()=>{});});
  const loading=page.waitForRequest(r=>r.url().endsWith(`/projects/${leadProject}/email-campaigns`));
  try{
    await page.goto(entry(source),{waitUntil:'domcontentloaded'});await loading;
    await page.getByRole('combobox',{name:'Project',exact:true}).selectOption(otherProject);
    await expect(page).toHaveURL(new RegExp(`project=${otherProject}`));
  }finally{release();await page.unrouteAll({behavior:'wait'});}
  await expect(editor).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('source_preparation')).toBe(false);
  expect(new URL(page.url()).searchParams.has('source_revision')).toBe(false);
});
