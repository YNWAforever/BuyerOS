import {expect,test,type APIRequestContext,type APIResponse} from '@playwright/test';
import {apiBase,bearer,leadBuyer,openLeadBuyer,resetLead,signInLead} from './fixtures/lead-workflow';

const intents=`${apiBase}/lead-intents`;
const observations=`${apiBase}/buyers/${leadBuyer}/lead-evidence`;
const leadCase=`${apiBase}/buyers/${leadBuyer}/lead-workflow`;

async function data(response:APIResponse,status=200){
  expect(response.status(),await response.text()).toBe(status);
  return (await response.json()).data;
}

async function seedSecondEvidencePage(request:APIRequestContext){
  let personId='';
  for(let index=1;index<=18;index++){
    const staged=await data(await request.post(intents,{headers:{...bearer,'Idempotency-Key':crypto.randomUUID()},data:{
      action:'observation.append',buyer_id:leadBuyer,payload:{claim:'employment',stance:'supports',checked_at:new Date().toISOString(),
        person:personId?{person_id:personId}:{full_name:'Second Page Fixture Purchaser',role:'Rice buyer'},
        sources:[{title:`Fixture evidence page source ${index}`,url:`https://buyer1.example.test/history/${index}`,
          excerpt:'The second fictional purchaser works for the fixture company.',source_kind:'official'}],
        rationale:'Verify the fixture purchasing team.',
      },
    }}),201);
    const receipt=await data(await request.post(`${intents}/${staged.id}/apply`,{
      headers:{...bearer,'Idempotency-Key':staged.submission_key},data:{},
    }));
    if(!personId){
      const page=await data(await request.get(`${observations}?offset=3&limit=1`,{headers:bearer}));
      expect(page.items[0].id).toBe(receipt.resource_id);
      personId=page.items[0].person_id;
      expect(personId).toBeTruthy();
    }
    await data(await request.post(`${intents}/${staged.id}/acknowledgements`,{
      headers:{...bearer,'Idempotency-Key':`ack-${staged.id}`},data:{},
    }));
  }
}

test.use({viewport:{width:390,height:844}});
test.beforeEach(async({request})=>resetLead(request));

test('evidence paging preserves the entered date and the person ID through save',async({page,request})=>{
  test.setTimeout(150_000);
  const first=await data(await request.get(`${observations}?limit=1`,{headers:bearer}));
  expect(first.total).toBe(3);
  const original=first.items[0];
  await seedSecondEvidencePage(request);
  await signInLead(page);
  await openLeadBuyer(page);
  const panel=page.getByRole('region',{name:'Manual lead evidence',exact:true});
  const person=panel.getByRole('combobox',{name:'Evidence person',exact:true});
  const date=panel.getByLabel(/^Evidence observed at/);
  const earlierDay=new Date(Date.now()-17*86_400_000).toISOString().slice(0,10);
  const entered=`${earlierDay}T09:30`;
  const instant=`${earlierDay}T01:30:00.000Z`;
  await expect(panel.getByText('1–20 / 21',{exact:true})).toBeVisible();
  await person.selectOption(original.person_id);
  await date.fill(entered);
  await panel.getByLabel('Evidence source title',{exact:true}).fill('Earlier official employment check');
  await panel.getByLabel('Evidence source URL',{exact:true}).fill('https://buyer1.example.test/earlier-check');
  await panel.getByLabel('Evidence excerpt',{exact:true}).fill('The fictional purchaser checked the register on the recorded date.');
  await panel.getByLabel('Evidence rationale',{exact:true}).fill('Retain the original verification time on this fixture observation.');
  await panel.getByRole('button',{name:'Next page',exact:true}).click();
  await expect(panel.getByText('21–21 / 21',{exact:true})).toBeVisible();
  await expect(panel.locator('article').getByText('Second Page Fixture Purchaser',{exact:true})).toBeVisible();
  await expect(person).toHaveValue(original.person_id);
  await expect(person.locator('option:checked')).toHaveText(original.person.full_name);
  await expect(date).toHaveValue(entered);
  const staged=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/lead-intents'));
  await panel.getByRole('button',{name:'Save lead evidence',exact:true}).click();
  const response=await staged;
  expect(response.status(),await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({buyer_id:leadBuyer,payload:{person:{person_id:original.person_id},checked_at:instant}});
  await expect(panel.getByText('Lead evidence saved.',{exact:true})).toBeVisible();
  const persisted=await data(await request.get(`${observations}?offset=21&limit=1`,{headers:bearer}));
  expect(persisted.items[0].person_id).toBe(original.person_id);
  expect(Date.parse(persisted.items[0].checked_at)).toBe(Date.parse(instant));
  await expect(date).toHaveValue(entered);
});

test('a fresh purchasing review uses a replacement for an expired employment source',async({page,request})=>{
  test.setTimeout(75_000);
  const before=await data(await request.get(observations,{headers:bearer}));
  const employment=before.items.find((row:{claim:string})=>row.claim==='employment');
  const procurement=before.items.find((row:{claim:string})=>row.claim==='procurement_scope');
  expect(employment.person_id).toBe(procurement.person_id);
  await data(await request.post('http://127.0.0.1:8000/fixture/lead-scenario',{data:{scenario:'expire_employment_source'}}));
  await signInLead(page);
  await openLeadBuyer(page,1,'Contacts');
  const review=page.getByRole('region',{name:'Lead contact preparation',exact:true});
  await review.getByRole('combobox',{name:'Review person',exact:true}).selectOption(employment.person_id);
  await review.getByRole('combobox',{name:'Review channel',exact:true}).selectOption('');
  await expect(review.getByRole('checkbox',{name:/employment.*Source no longer available/i})).toBeDisabled();
  await expect(review.getByText('Record a replacement for the unavailable source in Evidence.',{exact:true})).toBeVisible();
  await review.getByLabel('Review rationale',{exact:true}).fill('Verify the same purchaser against both current sources.');
  await review.getByLabel('I checked these sources and purchasing responsibilities.',{exact:true}).check();
  await expect(review.getByRole('button',{name:'Save purchasing review',exact:true})).toBeDisabled();

  await page.getByRole('tab',{name:'Evidence',exact:true}).click();
  const panel=page.getByRole('region',{name:'Manual lead evidence',exact:true});
  const expired=panel.locator('article').filter({hasText:'Source evidence is unavailable or expired.'});
  await expect(expired).toContainText(employment.person.full_name);
  await expired.getByRole('button',{name:'Record replacement evidence',exact:true}).click();
  await expect(panel.getByLabel('Evidence person',{exact:true})).toHaveValue(employment.person_id);
  await expect(panel.getByLabel('Evidence person',{exact:true})).toBeDisabled();
  await expect(panel.getByLabel('Evidence claim',{exact:true})).toHaveValue('employment');
  await expect(panel.getByLabel('Evidence claim',{exact:true})).toBeDisabled();
  await expect(panel.getByLabel('Evidence source title',{exact:true})).toBeFocused();
  const newTitle='Updated official employment register';
  await panel.getByLabel('Evidence source title',{exact:true}).fill(newTitle);
  await panel.getByLabel('Evidence source URL',{exact:true}).fill('https://buyer1.example.test/employment-register');
  await panel.getByLabel('Evidence excerpt',{exact:true}).fill('The fictional purchaser is listed in the current company register.');
  await panel.getByLabel('Evidence rationale',{exact:true}).fill('The current register replaces the expired company team page.');
  await panel.getByRole('button',{name:'Save lead evidence',exact:true}).click();
  await expect(panel.getByText('Lead evidence saved.',{exact:true})).toBeVisible();
  await expect(expired.getByText('Replaced by a later observation',{exact:true})).toBeVisible();
  const saved=await data(await request.get(observations,{headers:bearer}));
  const replacement=saved.items.find((row:{supersedes_id:string|null})=>row.supersedes_id===employment.id);
  expect(replacement).toMatchObject({person_id:employment.person_id,claim:'employment',sources:[{title:newTitle}]});
  expect(saved.items.find((row:{id:string})=>row.id===employment.id)).toMatchObject({redacted:true,sources:[]});
  expect(saved.total).toBe(before.total+1);

  await page.getByRole('tab',{name:'Contacts',exact:true}).click();
  await review.getByRole('combobox',{name:'Review person',exact:true}).selectOption(employment.person_id);
  await review.getByRole('combobox',{name:'Review channel',exact:true}).selectOption('');
  await review.getByLabel('Review employment',{exact:true}).selectOption('accepted');
  await review.getByLabel('Review procurement',{exact:true}).selectOption('accepted');
  await expect(review.getByRole('checkbox',{name:/Source no longer available/})).toHaveCount(0);
  await review.getByRole('checkbox',{name:new RegExp(newTitle)}).check();
  await review.getByRole('checkbox',{name:/procurement_scope.*Official fictional team page/}).check();
  await review.getByLabel('Review rationale',{exact:true}).fill('Verify the same purchaser against both current sources.');
  await review.getByLabel('I checked these sources and purchasing responsibilities.',{exact:true}).check();
  await review.getByRole('button',{name:'Save purchasing review',exact:true}).click();
  await expect(review.getByText('Purchasing review saved.',{exact:true})).toBeVisible();
  const reviews=await data(await request.get(`${apiBase}/buyers/${leadBuyer}/lead-reviews`,{headers:bearer}));
  const current=reviews.items.find((row:{rationale:string|null})=>row.rationale==='Verify the same purchaser against both current sources.');
  expect(current).toMatchObject({person_id:employment.person_id,employment:'accepted',procurement_scope:'accepted',context_current:true});
  expect(current.observation_ids.sort()).toEqual([procurement.id,replacement.id].sort());
});

test('a failed preflight sends no write and empty history restores the edited follow-up',async({page,request})=>{
  test.setTimeout(75_000);
  const original=await data(await request.get(leadCase,{headers:bearer}));
  await signInLead(page);
  await openLeadBuyer(page,1,'Contacts');
  const panel=page.getByRole('region',{name:'Lead contact preparation',exact:true});
  const save=panel.getByRole('button',{name:'Save lead work state',exact:true});
  const next=panel.getByLabel('Next lead action',{exact:true});
  await expect(save).toBeEnabled();
  await next.fill('Call this week');
  let historyUnavailable=true;
  const writes:string[]=[];
  await page.route(/\/lead-intents\?/,async route=>{
    if(historyUnavailable){
      await route.fulfill({status:503,json:{code:'TEMPORARY_UNAVAILABLE',message:'Fixture history unavailable',retryable:true}});
    }else await route.continue();
  });
  page.on('request',req=>{
    if(req.method()==='POST'&&new URL(req.url()).pathname.includes('/lead-intents'))writes.push(req.url());
  });
  await save.click();
  const refresh=panel.getByRole('button',{name:'Refresh original operations',exact:true});
  await expect(refresh).toBeVisible();
  await expect(panel.getByText('The save result is unconfirmed. Read the original operation before another edit.',{exact:true})).toHaveCount(0);
  await expect(next).toHaveValue('Call this week');
  await expect(save).toBeDisabled();
  expect(writes).toEqual([]);
  expect(await data(await request.get(leadCase,{headers:bearer}))).toMatchObject({version:original.version,next_action:original.next_action});
  expect((await data(await request.get(intents,{headers:bearer}))).items).toEqual([]);
  historyUnavailable=false;
  await refresh.click();
  await expect(save).toBeEnabled();
  await expect(next).toHaveValue('Call this week');
  await expect(panel.getByRole('button',{name:'Continue original operation',exact:true})).toHaveCount(0);
  await next.fill('Call on the confirmed business day');
  await save.click();
  await expect(panel.getByText('Lead work state saved.',{exact:true})).toBeVisible();
  expect(writes.filter(url=>url.endsWith('/lead-intents'))).toHaveLength(1);
  expect(writes.filter(url=>url.endsWith('/apply'))).toHaveLength(1);
  expect(await data(await request.get(leadCase,{headers:bearer}))).toMatchObject({version:original.version+1,next_action:'Call on the confirmed business day'});
});
