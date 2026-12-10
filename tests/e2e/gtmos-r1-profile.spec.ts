import {expect,test} from '@playwright/test';
import {resetLead} from './fixtures/lead-workflow';
import {signInWorkbench,workspace} from './fixtures/workbench-auth';

const profileEntry='/app/overview';

test('a saved profile opens for exact review and research recovers from a failed profile read',async({browser,request})=>{
  test.setTimeout(90_000);
  await resetLead(request);
  const operatorContext=await browser.newContext({viewport:{width:390,height:844},permissions:['clipboard-read','clipboard-write']});
  const reviewerContext=await browser.newContext({viewport:{width:390,height:844}});
  try{
    const operator=await operatorContext.newPage(),reviewer=await reviewerContext.newPage();
    operator.setDefaultTimeout(12_000);reviewer.setDefaultTimeout(12_000);
    await signInWorkbench(operator,true,'access');
    await operator.getByRole('button',{name:'New project',exact:true}).click();
    await operator.getByLabel('Company name').fill('Harbor Instruments');
    await operator.getByLabel('Product / service').fill('Industrial temperature sensors');
    await operator.getByLabel('Value proposition').fill('Monitors cold storage temperatures for distributors.');
    await operator.getByRole('button',{name:'Continue',exact:true}).click();
    await operator.getByLabel('Markets (country codes or names)').fill('GB');
    await operator.getByLabel('Languages (codes or names)').fill('en');
    await operator.getByRole('checkbox',{name:'Distributor',exact:true}).check();
    await operator.getByRole('button',{name:'Continue',exact:true}).click();
    await operator.getByLabel('Must have',{exact:true}).fill('Distributes industrial temperature sensors in the UK');
    await operator.getByRole('checkbox',{name:/I confirm these buyer requirements/}).check();
    await operator.getByRole('button',{name:'Continue',exact:true}).click();
    const saved=operator.waitForResponse(response=>response.status()===201&&response.request().method()==='POST'&&response.url().endsWith('/icp-versions'));
    await operator.getByRole('button',{name:'Save profile',exact:true}).click();
    const {data:profile}=await (await saved).json();

    const panel=operator.getByRole('region',{name:'Profile details',exact:true});
    await expect(panel.getByText('Waiting for reviewer',{exact:true})).toBeVisible();
    await expect(panel.getByRole('button',{name:'Approve profile',exact:true})).toHaveCount(0);
    await panel.getByRole('button',{name:'Copy review link',exact:true}).click();
    await expect(panel.getByText('Review link copied.',{exact:true})).toBeVisible();
    const link=new URL(await operator.evaluate(()=>navigator.clipboard.readText()));
    expect(link.pathname).toBe(profileEntry);
    expect(Object.fromEntries(link.searchParams)).toEqual({workspace,project:profile.project_id,profile:profile.id,review:'1'});

    await signInWorkbench(reviewer,false,'reviewer',link.pathname+link.search);
    const review=reviewer.getByRole('region',{name:'Profile details',exact:true});
    await expect(review.getByRole('heading',{name:'Profile version 1 · saved'})).toBeVisible();
    const confirm=review.getByRole('checkbox',{name:'Confirm approval of this exact version v1'});
    await review.getByRole('button',{name:'Review profile v1',exact:true}).click();
    await expect(confirm).toBeFocused();
    await confirm.check();
    const approval=reviewer.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith(`/icp-versions/${profile.id}/approve`));
    await review.getByRole('button',{name:'Approve profile',exact:true}).click();
    const approved=await approval;
    expect(approved.status()).toBe(200);
    expect(await approved.request().headerValue('x-buyeros-if-match')).toBe('"1"');
    expect(approved.request().postDataJSON()).toMatchObject({confirmation:true,content_hash:profile.content_hash});
    await expect(review.getByText('Current approved: v1',{exact:true})).toBeVisible();
    await review.getByRole('button',{name:'Open research setup',exact:true}).click();
    const reviewerRuns=reviewer.getByRole('region',{name:'Research runs',exact:true});
    await expect(reviewerRuns.getByText('Current approved profile verified.',{exact:true})).toBeVisible();
    await expect(reviewerRuns.getByRole('button',{name:'Start research',exact:true})).toBeDisabled();

    await operator.reload();
    await expect(panel.getByText('Current approved: v1',{exact:true})).toBeVisible();
    let projectReads=0,capabilityReads=0,researchPosts=0;
    await operator.route(`**/projects/${profile.project_id}`,async route=>{
      if(route.request().method()!=='GET')return route.continue();
      projectReads++;
      if(projectReads===1)return route.fulfill({status:503,json:{code:'TEMPORARY_UNAVAILABLE',message:'Fixture read interruption',retryable:true}});
      return route.continue();
    });
    await operator.route('**/capabilities',route=>{
      capabilityReads++;
      const items=['research','contact_enrichment','draft_generation','mailbox','crm'].map(name=>({name,
        status:name==='research'?'ready':'disabled',reason_codes:[],checked_at:'2026-10-14T00:00:00Z',billable:false}));
      return route.fulfill({json:{data:{items,offset:0,limit:5,total:5},request_id:'fixture-capabilities',data_mode:'live'}});
    });
    operator.on('request',outgoing=>{if(outgoing.method()==='POST'&&outgoing.url().endsWith('/runs'))researchPosts++;});
    await panel.getByRole('button',{name:'Open research setup',exact:true}).click();
    const runs=operator.getByRole('region',{name:'Research runs',exact:true});
    await expect(runs.getByText('Could not verify the current buyer profile.',{exact:false})).toBeVisible();
    const start=runs.getByRole('button',{name:'Start research',exact:true});
    await expect(start).toBeDisabled();
    await expect(runs.getByText('Approve the current buyer profile before research.',{exact:true})).toHaveCount(0);
    await runs.getByLabel('Target companies').fill('13');
    await runs.getByRole('button',{name:'Retry profile check',exact:true}).click();
    await expect(runs.getByText('Current approved profile verified.',{exact:true})).toBeVisible();
    await expect(runs.getByLabel('Target companies')).toHaveValue('13');
    await expect(start).toBeEnabled();
    expect(projectReads).toBe(2);
    expect(capabilityReads).toBe(1);
    expect(researchPosts).toBe(0);

    const stale=new URL(operator.url());
    stale.searchParams.set('research_profile','e1000000-0000-4000-8000-000000000001');
    await operator.goto(stale.href);
    await expect(runs.getByText('The linked profile is no longer the current approved version.',{exact:true})).toBeVisible();
    await expect(start).toBeDisabled();
    await runs.getByRole('button',{name:'Open current research setup',exact:true}).click();
    await expect(start).toBeEnabled();
    expect(new URL(operator.url()).searchParams.get('research_profile')).toBeNull();
    expect(researchPosts).toBe(0);
  }finally{
    await operatorContext.close();await reviewerContext.close();
  }
});
