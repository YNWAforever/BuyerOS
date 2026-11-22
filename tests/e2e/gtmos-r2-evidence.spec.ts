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
