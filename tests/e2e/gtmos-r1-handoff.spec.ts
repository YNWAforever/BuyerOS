import {expect as playwrightExpect,test,type APIRequestContext,type Page} from '@playwright/test';
import {apiBase,entry,leadBuyer,leadProject,resetLead,signInLead} from './fixtures/lead-workflow';
import {project as defaultSecondProject,workspace} from './fixtures/workbench-auth';
import {prepareRollback} from './fixtures/rollout-rollback';

// Preparation writes settle through apply, readback and acknowledgement on the local database.
const expect=playwrightExpect.configure({timeout:15_000});
const operator={Authorization:'Bearer fixture-access'};
const reviewer={Authorization:'Bearer fixture-reviewer'};
const viewer={Authorization:'Bearer fixture-viewer'};
const shareMemberships=['e0000000-0000-4000-8000-000000000005','e0000000-0000-4000-8000-000000000007'];
const title='Trial lot purchasing follow-up';
const body='Could we discuss your preferred trial lot and purchasing window?';
const panelFor=(page:Page)=>page.getByRole('region',{name:'Lead preparations',exact:true});

async function readData(request:APIRequestContext,path:string,headers=operator){
  const response=await request.get(`${apiBase}${path}`,{headers});
  expect(response.ok(),await response.text()).toBe(true);
  return (await response.json()).data;
}

test('an operator, reviewer and viewer reopen one exact prospect preparation',async({page,browser,request,baseURL},testInfo)=>{
  // Real role sign-ins, three independent browser sessions and a held save response.
  test.setTimeout(testInfo.config.metadata.reviewedCampaign?240_000:120_000);
  await resetLead(request,{reviewNamesakes:true});
  let secondProject=defaultSecondProject;
  if(testInfo.config.metadata.rolloutRollback){
    // CRM uses the other unit. Keep the preparation's scope-change check within the unassigned directory.
    const comparison=await request.post(`http://127.0.0.1:8000/v1/workspaces/${workspace}/projects`,{
      headers:{Authorization:'Bearer fixture-admin','Idempotency-Key':crypto.randomUUID()},
      data:{name:'Unassigned rollback comparison',company_name:'Fixture seller',offer:'Sample orders',markets:['SG'],language_preferences:['en']},
    });
    expect(comparison.ok(),await comparison.text()).toBe(true);
    secondProject=(await comparison.json()).data.id;
  }
  const reviewContext=await browser.newContext({baseURL});
  const viewContext=await browser.newContext({baseURL,viewport:{width:390,height:844},hasTouch:true});
  try{
    const reviewPage=await reviewContext.newPage();
    const viewerPage=await viewContext.newPage();
    await signInLead(page,'/app/overview','access');
    const reviewCard='[data-work-queue-kind="awaiting_review"]';
    await expect(page.locator(`${reviewCard} output`)).toHaveText('24');
    await page.locator(`${reviewCard} button`).press('Enter');
    const queue=page.getByRole('region',{name:'Awaiting review',exact:true});
    await queue.getByRole('button',{name:'Next page'}).press('Enter');
    const row=queue.getByRole('button',{name:'Fixture Rice Buyer 24 buyer1.example.test',exact:true});
    await expect(queue.getByRole('button',{name:/Fixture Rice Buyer 24 buyer/})).toHaveCount(2);
    await row.press('Enter');
    const dossier=page.getByRole('dialog',{name:'Buyer details: Fixture Rice Buyer 24'});
    await expect(dossier.getByText('Domain: buyer1.example.test',{exact:true})).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`offset=12.*buyer=${leadBuyer}`));
    await page.goBack();
    await expect(row).toBeFocused();
    await row.press('Enter');
    await expect(dossier).toBeVisible();
    await page.reload();
    await expect(dossier.getByRole('heading',{name:'Fixture Rice Buyer 24'})).toBeFocused();
    await dossier.getByRole('button',{name:'Discuss in Studio',exact:true}).click();
    await expect(page).toHaveURL(new RegExp(`/app/discussions/new/prospect/${leadBuyer}/2`));
    await page.getByRole('button',{name:'Prepare a follow-up',exact:true}).click();
    const composer=page.getByRole('textbox',{name:'Message BuyerOS'});
    await expect(composer).toHaveValue(/Fixture Rice Buyer 24/);
    await composer.fill('Prepare a follow-up about trial quantities and timing.');
    const picker=page.locator('.conversation-prospect-offer');
    await picker.locator('summary').click();
    await expect(picker.getByText('Revision 2',{exact:false})).toBeVisible();
    await expect(picker.getByText('Revision 4',{exact:false})).toBeVisible();
    await expect(picker.locator('time[datetime]')).toHaveCount(2);
    await picker.getByRole('checkbox',{name:'Fixture product.pptx',exact:true}).check();
    await picker.getByRole('checkbox',{name:'Fixture trial terms.txt',exact:true}).check();
    const turnPosted=page.waitForResponse(row=>row.request().method()==='POST'&&row.url().endsWith('/conversation-turns'));
    await page.getByRole('button',{name:'Send message',exact:true}).click();
    const sent=await turnPosted;
    expect(sent.ok(),await sent.text()).toBe(true);
    expect(sent.request().postDataJSON().offer_sources.documents.map((doc:{version:number})=>doc.version).sort()).toEqual([2,4]);
    const created=(await sent.json()).data;
    const threadUrl=`/app/discussions/s/${created.thread.id}`;
    await expect(page).toHaveURL(new RegExp(threadUrl));
    await page.getByRole('button',{name:'Open outreach preparations',exact:true}).click();
    const panel=panelFor(page);
    await panel.getByRole('button',{name:'Draft a preparation from this discussion',exact:true}).click();
    await panel.getByRole('textbox',{name:'Preparation subject',exact:true}).fill(title);
    await panel.getByRole('textbox',{name:'Preparation body',exact:true}).fill(body);
    await panel.getByRole('checkbox',{name:'Thai jasmine rice',exact:true}).check();
    await panel.getByRole('checkbox',{name:'Trial lots are available',exact:true}).check();

    let releaseApply!:()=>void;
    const holdApply=new Promise<void>(resolve=>{releaseApply=resolve;});
    let reportCommit!:(id:string)=>void;
    const committed=new Promise<string>(resolve=>{reportCommit=resolve;});
    await page.route('**/lead-intents/*/apply',async route=>{
      const response=await route.fetch();
      const data=(await response.json()).data;
      if(!response.ok()||!data?.resource_id){
        await route.fulfill({response});
        return;
      }
      reportCommit(data.resource_id);
      await holdApply;
      await route.fulfill({status:503,json:{code:'TEMPORARY_UNAVAILABLE',message:'Synthetic interrupted response',retryable:true}});
    });
    await panel.getByRole('button',{name:'Save to outreach preparations',exact:true}).click();
    const resourceId=await committed;
    try{
      const project=page.getByRole('combobox',{name:'Project',exact:true});
      await project.selectOption(secondProject);
      expect(new URL(page.url()).searchParams.get('project')).toBe(leadProject);
      await expect(panel.getByRole('textbox',{name:'Preparation body',exact:true})).toHaveValue(body);
    }finally{releaseApply();}
    await page.unroute('**/lead-intents/*/apply');
    await panel.getByRole('button',{name:'Read original operation',exact:true}).waitFor();
    await page.once('dialog',dialog=>dialog.accept());
    await page.reload();
    await panel.getByRole('button',{name:'Read original operation',exact:true}).click();
    await expect(panel.getByRole('textbox',{name:'Preparation subject',exact:true})).toHaveValue(title);
    await expect(panel.getByRole('textbox',{name:'Preparation body',exact:true})).toHaveValue(body);
    const exact=await panel.getByRole('link',{name:'Open this preparation revision',exact:true}).getAttribute('href');
    expect(exact).toContain(`preparation=${resourceId}`);
    const record=await readData(request,`/lead-preparations/${resourceId}`);
    expect(record).toMatchObject({id:resourceId,buyer_id:leadBuyer,project_id:leadProject,revision_number:1,
      content:{subject:title,body,origin_discussion:{discussion_id:created.thread.id,discussion_version:created.thread.version}}});
    expect(record.blockers).toEqual([]);
    const currentLink=new URL(exact!,page.url());
    expect(currentLink.searchParams.get('return_buyer')).toBe(leadBuyer);
    expect(currentLink.searchParams.get('return_position')).toBe('22');
    currentLink.searchParams.delete('revision');
    const reviewPath=currentLink.pathname+currentLink.search;
    await panel.getByRole('button',{name:'Draft a preparation from this discussion',exact:true}).click();
    await panel.getByRole('textbox',{name:'Preparation subject',exact:true}).fill('Alternative purchasing follow-up');
    await panel.getByRole('textbox',{name:'Preparation body',exact:true}).fill('Could we discuss an alternative quantity?');
    await panel.getByRole('checkbox',{name:'Thai jasmine rice',exact:true}).check();
    const alternativeApply=page.waitForResponse(response=>response.request().method()==='POST'&&/\/lead-intents\/[^/]+\/apply$/.test(response.url()));
    await panel.getByRole('button',{name:'Save to outreach preparations',exact:true}).click();
    const alternativeSaved=await alternativeApply;
    expect(alternativeSaved.status()).toBe(200);
    const {resource_id:otherId}=(await alternativeSaved.json()).data;
    expect(otherId).toBeTruthy();
    expect(otherId).not.toBe(resourceId);
    const savedPreparation=panel.getByRole('combobox',{name:'Saved preparation'});
    await expect(savedPreparation).toHaveValue(otherId);
    await expect(savedPreparation.locator('option:checked')).toHaveText(/Alternative purchasing follow-up/);
    const reason=panel.getByRole('textbox',{name:'Content review reason',exact:true});
    const requestReview=panel.getByRole('button',{name:'Request content review',exact:true});
    const loadHistory=panel.getByRole('button',{name:'Load revision history',exact:true});
    const alternativeHistory=`**/lead-preparations/${otherId}/revisions?*`;
    let releaseHistory!:()=>void;
    const heldHistory=new Promise<void>(resolve=>{releaseHistory=resolve;});
    await page.route(alternativeHistory,async route=>{
      const response=await route.fetch();
      await heldHistory;
      await route.fulfill({response});
    });
    try{
      await reason.fill('Check the alternative quantity before review.');
      const historyRequest=page.waitForRequest(alternativeHistory);
      await loadHistory.click();
      await historyRequest;
      await savedPreparation.selectOption(resourceId);
      await expect(panel.getByRole('textbox',{name:'Preparation body',exact:true})).toHaveValue(body);
      await expect(reason).toBeEmpty();
      await expect(requestReview).toBeDisabled();

      const lateHistory=page.waitForResponse(alternativeHistory);
      releaseHistory();
      expect((await lateHistory).status()).toBe(200);
      await loadHistory.click();
      const history=panel.locator('article').filter({hasText:'Historical revision'});
      await expect(history).toHaveText([/Could we discuss your preferred trial lot and purchasing window\?/]);
    }finally{
      releaseHistory();
      await page.unroute(alternativeHistory);
    }
    await reason.fill('Request review of this specific trial follow-up.');
    await requestReview.click();
    await expect(panel.getByText('Preparation state: review_requested',{exact:true})).toBeVisible();

    await panel.getByRole('link',{name:'Back to review queue'}).click();
    await expect(dossier.getByText('Domain: buyer1.example.test',{exact:true})).toBeVisible();
    const privateThread=await request.get(`${apiBase}/conversation-threads/${created.thread.id}`,{headers:viewer});
    expect(privateThread.status()).toBe(404);
    const unsharedPreparation=await readData(request,`/lead-preparations/${resourceId}`,viewer);
    expect(unsharedPreparation.content?.origin_discussion??null).toBeNull();
    let version=created.thread.version;
    for(const member of shareMemberships){
      const grant=await request.put(`${apiBase}/conversation-threads/${created.thread.id}/shares/${member}`,{
        headers:{...operator,'Idempotency-Key':crypto.randomUUID(),'If-Match':`"${version}"`},data:{role:'viewer'},
      });
      expect(grant.ok(),await grant.text()).toBe(true);
      version=(await grant.json()).data.version;
    }
    await signInLead(reviewPage,exact!,'reviewer');
    const reviewPanel=panelFor(reviewPage);
    await expect(reviewPanel.getByRole('heading',{name:'Preparation revision 1',exact:true})).toBeVisible();
    await expect(reviewPanel.getByText(body,{exact:true})).toBeVisible();
    await reviewPanel.getByRole('link',{name:'Open current preparation',exact:true}).click();
    await expect(reviewPanel.getByRole('textbox',{name:'Preparation body',exact:true})).toHaveValue(body);
    await expect(reviewPanel.getByRole('button',{name:'Save preparation revision',exact:true})).toHaveCount(0);
    await reviewPanel.getByRole('textbox',{name:'Content review reason',exact:true}).fill('Checked the two approved sources and exact content.');
    await reviewPanel.getByLabel('I reviewed this exact preparation content.').check();
    await reviewPanel.getByRole('button',{name:'Mark content reviewed',exact:true}).click();
    await expect(reviewPanel.getByText('Preparation state: reviewed',{exact:true})).toBeVisible({timeout:20_000});
    const reviewed=await readData(request,`/lead-preparations/${resourceId}`,reviewer);
    expect(reviewed).toMatchObject({state:'reviewed',revision_id:record.revision_id});

    if(testInfo.config.metadata.reviewedCampaign){
      const {exerciseReviewedCampaign}=await import('./fixtures/reviewed-campaign');
      await test.step('recover the reviewed campaign draft and accept the original sales follow-up',async()=>{
        await exerciseReviewedCampaign(page,reviewPage,request,exact!);
      });
      await reviewPage.goto(entry(reviewPath));
      await page.goto(entry('/app/overview'));
    }
    await reviewPanel.getByRole('link',{name:'Back to review queue'}).click();
    await expect(reviewPage.getByRole('dialog').getByText('Domain: buyer1.example.test',{exact:true})).toBeVisible();
    await expect(reviewPage.locator(`${reviewCard} output`)).toHaveText('24');
    await signInLead(viewerPage,reviewPath,'viewer');
    const viewerPanel=panelFor(viewerPage);
    await expect(viewerPanel.getByRole('textbox',{name:'Preparation body',exact:true})).toHaveValue(body);
    await expect(viewerPanel.getByRole('textbox',{name:'Preparation body',exact:true})).toHaveAttribute('readonly','');
    await expect(viewerPanel.getByRole('button',{name:'Mark content reviewed',exact:true})).toHaveCount(0);
    await viewerPage.goto(exact!);
    await expect(viewerPanel.getByRole('heading',{name:'Preparation revision 1',exact:true})).toBeVisible();
    await expect(viewerPanel.getByText(body,{exact:true})).toBeVisible();
    await viewerPage.reload();
    await viewerPanel.getByRole('link',{name:'Open originating discussion',exact:true}).click();
    await expect(viewerPage).toHaveURL(new RegExp(threadUrl));
    await expect(viewerPage.locator('.conversation-transcript')).toContainText('Prepare a follow-up about trial quantities and timing.');
    await expect(viewerPage.getByRole('textbox',{name:'Message BuyerOS'})).toBeDisabled();
    const shared=await readData(request,`/conversation-threads/${created.thread.id}`,viewer);
    expect(shared.buyerId).toBe(leadBuyer);
    expect(shared.sources).toHaveLength(2);

    const preparations=await readData(request,`/buyers/${leadBuyer}/lead-preparations?discussion_id=${created.thread.id}`);
    expect(preparations.items.map((item:{id:string})=>item.id).sort()).toEqual([otherId,resourceId].sort());
    expect(preparations.items.find((item:{id:string})=>item.id===otherId)).toMatchObject({state:'editing',revision_number:1});
    const next=await request.get(`${apiBase.replace(leadProject,secondProject)}/lead-preparations/${resourceId}`,{headers:operator});
    expect(next.status()).toBe(404);
    await page.getByRole('combobox',{name:'Project',exact:true}).selectOption(secondProject);
    await expect(page).toHaveURL(new RegExp(`project=${secondProject}`));
    const scope=new URL(page.url()).searchParams;
    for(const key of ['buyer','discussion','discussion_version','preparation','revision'])expect(scope.has(key)).toBe(false);
    const returned=entry(reviewPath);
    await page.goto(returned);
    await expect(panel.getByRole('textbox',{name:'Preparation body',exact:true})).toHaveValue(body);
    const counts=await (await request.get('http://127.0.0.1:8000/fixture/lead-counts')).json();
    expect(counts).toMatchObject({fixture_only:true,provider_operations:0,model_receipts:0,formal_drafts:0,send_events:0});

    await viewerPage.getByLabel('Account menu',{exact:true}).click();
    await viewerPage.getByRole('combobox',{name:'Language',exact:true}).selectOption('zh-HK');
    await expect(viewerPage.locator('html')).toHaveAttribute('lang','zh-HK');
    await viewerPage.goto(exact!);
    const translated=viewerPage.getByRole('region',{name:'聯絡準備稿',exact:true});
    await expect(translated.getByRole('heading',{name:'準備版本 1',exact:true})).toBeVisible();
    await expect(translated.getByText(body,{exact:true})).toBeVisible();
    if(testInfo.config.metadata.reviewedCampaign){
      await expect(translated.getByRole('link',{name:'建立推廣活動草稿'})).toHaveCount(0);
      await viewerPage.goto(entry(`/app/outreach?source_preparation=${resourceId}&source_revision=${record.revision_id}`));
      const campaigns=viewerPage.getByRole('region',{name:'電郵推廣活動',exact:true});
      await expect(campaigns.getByRole('alert')).toContainText('需要推廣活動編輯權限');
      await expect(campaigns.getByRole('button',{name:'儲存草稿'})).toHaveCount(0);
      expect(await viewerPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await viewerPage.goto(exact!);
    }
    await translated.getByRole('link',{name:'返回待審核佇列',exact:true}).tap();
    const mobileDossier=viewerPage.locator('dialog.review-dossier:modal');
    await expect(mobileDossier).toContainText('buyer1.example.test');
    await expect(mobileDossier.getByRole('textbox')).toHaveCount(0);
    expect(await mobileDossier.evaluate(el=>el.getBoundingClientRect().width)).toBe(390);
    await viewerPage.goto(exact!);
    await translated.getByRole('link',{name:'開啟原始對話',exact:true}).click();
    await expect(viewerPage.locator('.conversation-transcript')).toContainText('Prepare a follow-up about trial quantities and timing.');
    await expect(viewerPage.getByRole('textbox',{name:'向 BuyerOS 傳送訊息'})).toBeDisabled();
    expect(await viewerPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

    await test.step('disabled admission preserves the prior home bookmark and exact review links',async()=>{
      const writes:string[]=[];
      viewerPage.on('request',request=>{
        const path=new URL(request.url()).pathname;
        if(request.method()==='POST'&&/\/(lead-intents|conversation-turns)(\/|$)/.test(path))writes.push(path);
      });
      const rollback=testInfo.config.metadata.rolloutRollback?await prepareRollback(request,apiBase):null;
      if(!rollback)await viewerPage.route(`**/projects/${leadProject}/sales-tasks/capability`,async route=>{
        const response=await route.fetch();
        expect(response.ok(),await response.text()).toBe(true);
        const payload=await response.json();
        await route.fulfill({response,json:{...payload,data:{...payload.data,admission_enabled:false}}});
      });
      await viewerPage.goto(entry('/app'));
      await expect(viewerPage.locator('.live-scope-grid')).toBeVisible();
      await expect(viewerPage.locator('.live-nav-conversation')).toHaveCount(0);
      await viewerPage.goto(exact!);
      await expect(translated.getByRole('heading',{name:'準備版本 1',exact:true})).toBeVisible();
      await expect(translated.getByText(body,{exact:true})).toBeVisible();
      expect(await readData(request,`/lead-preparations/${resourceId}`,viewer)).toMatchObject({state:'reviewed',revision_id:record.revision_id});
      await translated.getByRole('link',{name:'開啟原始對話',exact:true}).click();
      await expect(viewerPage).toHaveURL(new RegExp(threadUrl));
      await expect(viewerPage.locator('.conversation-transcript')).toContainText('Prepare a follow-up about trial quantities and timing.');
      await expect(viewerPage.getByRole('textbox',{name:'向 BuyerOS 傳送訊息'})).toBeDisabled();
      if(rollback){
        await viewerPage.goto(entry('/app/overview'));
        await expect(viewerPage.locator('.live-scope-grid')).toBeVisible();
        await expect(viewerPage.getByRole('heading',{name:/^(每日工作佇列|Daily work queue)$/})).toBeVisible();
        await rollback.verify(viewerPage);
      }
      expect(writes).toEqual([]);
    });
    if(testInfo.config.metadata.reviewedCampaign){
      await viewerPage.getByLabel(/^(Account menu|帳戶選單)$/).click();
      await viewerPage.getByRole('combobox',{name:/Language|語言/}).selectOption('en');
      await expect(viewerPage.locator('html')).toHaveAttribute('lang','en');
      const {verifySupersededCampaignSource}=await import('./fixtures/reviewed-campaign');
      await verifySupersededCampaignSource(reviewPage,page,exact!,entry(reviewPath));
    }
  }finally{
    await reviewContext.close();
    await viewContext.close();
  }
});
