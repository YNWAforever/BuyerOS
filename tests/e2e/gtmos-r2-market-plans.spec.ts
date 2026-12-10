import {expect,test,type APIRequestContext} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {leadProject} from './fixtures/lead-workflow';
import {signInWorkbench,workspace} from './fixtures/workbench-auth';

const workspaceApi=`http://127.0.0.1:8000/v1/workspaces/${workspace}`;
const write=(actor:'access'|'reviewer')=>({Authorization:`Bearer fixture-${actor}`,'Idempotency-Key':randomUUID()});

async function createProject(request:APIRequestContext){
  const response=await request.post(`${workspaceApi}/projects`,{headers:write('access'),data:{
    name:'Market plan browser fixture',company_name:'Fixture Wholesale',offer:'Case-packed food for regional distributors',
    markets:['US'],language_preferences:['en'],
  }});
  expect(response.status(),await response.text()).toBe(201);
  const {data:project}=await response.json();
  const profileResponse=await request.post(`${workspaceApi}/projects/${project.id}/icp-versions`,{headers:write('access'),data:{
    basis_offer_revision:project.offer_revision,markets:['US'],buyer_types:['distributor'],languages:['en'],
    offer_facts:[{id:randomUUID(),field:'product',value:'Case-packed food',provenance:'user_entered',approved:false}],
    requirements:[{id:randomUUID(),text:'Distributes packaged food to local wholesalers',category:'must',hard_exclusion:false}],
  }});
  expect(profileResponse.status(),await profileResponse.text()).toBe(201);
  const {data:profile}=await profileResponse.json();
  const approval=await request.post(`${workspaceApi}/icp-versions/${profile.id}/approve`,{
    headers:{...write('reviewer'),'If-Match':`"${profile.number}"`},
    data:{expected_project_version:project.version,content_hash:profile.content_hash,confirmation:true},
  });
  expect(approval.status(),await approval.text()).toBe(200);
  return project.id as string;
}

test('a mobile market plan pins the approved offer and protects a newer decision',async({page,browser,request,baseURL})=>{
  test.setTimeout(95_000);
  await page.setViewportSize({width:390,height:844});
  page.setDefaultTimeout(12_000);
  const project=await createProject(request);
  const scope=`workspace=${workspace}&project=${project}`;
  const endpoint=`${workspaceApi}/projects/${project}/commercial/market-plans`;
  await signInWorkbench(page,false,'access',`/app/market-plans?${scope}`);
  await expect(page.getByRole('combobox',{name:'Project',exact:true})).toHaveValue(project);
  const list=page.getByRole('region',{name:'Market plans',exact:true});
  await list.getByRole('button',{name:'New market plan',exact:true}).click();
  const form=page.getByRole('form',{name:'New market plan',exact:true});
  await expect(form.getByLabel('Plan name',{exact:true})).toBeFocused();
  await expect(form.getByText('Reviewed profile v1 · Offer revision 1',{exact:true})).toBeVisible();
  await form.getByLabel('Plan name',{exact:true}).fill('US regional wholesale trial');
  await form.getByLabel('Target segment',{exact:true}).fill('Regional wholesalers');
  await form.getByRole('combobox',{name:'Route to market',exact:true}).selectOption('distributor');
  await form.getByRole('combobox',{name:'Target measure',exact:true}).selectOption('paid_trials');
  await form.getByLabel('Target count',{exact:true}).fill('3');
  await form.getByLabel('Currency code',{exact:true}).fill('USD');
  await form.getByLabel('Next review',{exact:true}).fill('2026-12-04');
  await form.getByLabel('Price assumptions',{exact:true}).fill('Compare two carton sizes.');
  await form.getByLabel('Decision notes',{exact:true}).fill('Test distributor terms before committing spend.');
  const created=page.waitForResponse(response=>response.url().endsWith('/commercial/market-plans')&&response.request().method()==='POST');
  await form.getByRole('button',{name:'Save market plan',exact:true}).click();
  const saved=await created;
  expect(saved.status(),await saved.text()).toBe(201);
  const input=saved.request().postDataJSON();
  const {data:plan}=await saved.json();
  expect(plan).toMatchObject({market:'US',profile_number:1,offer_revision:1,version:1,
    target_measure:'paid_trials',target_count:3,next_review_on:'2026-12-04'});
  await expect(page).toHaveURL(url=>url.searchParams.get('plan')===plan.id);
  const detail=page.getByRole('region',{name:'Market plan',exact:true});
  await expect(detail.getByText('3 Paid trials',{exact:true})).toBeVisible();
  await expect(detail.getByRole('link',{name:'Reviewed profile v1',exact:true})).toHaveAttribute('href',new RegExp(`review=1&profile=${plan.profile_id}$`));
  await detail.getByRole('button',{name:'Edit market plan',exact:true}).click();
  const edit=page.getByRole('form',{name:'Edit market plan',exact:true});
  await edit.getByLabel('Target count',{exact:true}).fill('7');
  const {market,profile_id,profile_hash,offer_revision,...mutable}=input;
  expect({market,profile_id,profile_hash,offer_revision}).toEqual({
    market:plan.market,profile_id:plan.profile_id,profile_hash:plan.profile_hash,offer_revision:plan.offer_revision,
  });
  const fromAnotherEditor=await request.put(`${endpoint}/${plan.id}`,{headers:{...write('access'),
    'If-Match':'"1"'},data:{...mutable,target_measure:'accounts_assessed',target_count:12}});
  expect(fromAnotherEditor.status(),await fromAnotherEditor.text()).toBe(200);
  const conflict=page.waitForResponse(response=>response.url().endsWith(`/commercial/market-plans/${plan.id}`)&&response.request().method()==='PUT');
  await edit.getByRole('button',{name:'Save market plan',exact:true}).click();
  expect((await conflict).status()).toBe(412);
  await expect(edit.getByRole('alert')).toBeVisible();
  await expect(edit.getByLabel('Target count',{exact:true})).toHaveValue('7');
  await edit.getByRole('button',{name:'Reload market plans',exact:true}).click();
  await expect(detail.getByText('12 Accounts assessed',{exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  const viewer=await browser.newContext({baseURL,viewport:{width:390,height:844}});
  try{
    const readOnly=await viewer.newPage();
    await signInWorkbench(readOnly,false,'viewer',`/app/market-plans?${scope}&plan=${plan.id}`);
    await expect(readOnly.getByRole('heading',{name:plan.name,exact:true})).toBeVisible();
    await expect(readOnly.getByRole('button',{name:/^(New|Edit) market plan$/})).toHaveCount(0);
    await readOnly.getByRole('combobox',{name:'Project',exact:true}).selectOption(leadProject);
    await expect(readOnly).toHaveURL(url=>url.searchParams.get('project')===leadProject&&!url.searchParams.has('plan'));
    await expect(readOnly.getByText('No market plans yet.',{exact:true})).toBeVisible();
    await expect(readOnly.getByRole('heading',{name:plan.name,exact:true})).toHaveCount(0);
  }finally{await viewer.close();}
});

test('one reviewed account can participate in two plans independently',async({page,browser,request,baseURL})=>{
  test.setTimeout(80_000);
  await page.setViewportSize({width:390,height:844});
  page.setDefaultTimeout(12_000);
  const project=await createProject(request);
  const scope=`workspace=${workspace}&project=${project}`;
  const path=`${workspaceApi}/projects/${project}/commercial`;
  const auth={Authorization:'Bearer fixture-access'};
  const plans=await request.get(`${path}/market-plans`,{headers:auth});
  expect(plans.status(),await plans.text()).toBe(200);
  const basis=(await plans.json()).data.reviewed_basis;
  const directory=await request.get(`${workspaceApi}/eligible-assignees`,{headers:auth});
  expect(directory.status(),await directory.text()).toBe(200);
  const owner=(await directory.json()).data.items[0].membership_id;
  async function createPlan(name:string,route:string){
    const result=await request.post(`${path}/market-plans`,{headers:write('access'),data:{
      name,route_to_market:route,segment:'Regional distributors',owner_membership_id:owner,currency:'USD',
      price_assumptions:'',decision_notes:'Compare terms.',target_measure:'paid_trials',target_count:3,next_review_on:'2026-12-08',
      market:'US',profile_id:basis.profile_id,profile_hash:basis.profile_hash,offer_revision:basis.offer_revision,
    }});
    expect(result.status(),await result.text()).toBe(201);
    return (await result.json()).data.id as string;
  }
  const direct=await createPlan('Direct wholesale trial','direct');
  const distributor=await createPlan('Distributor trial','distributor');
  const imports=`${workspaceApi}/projects/${project}/buyer-imports`;
  const eastDomain=`east-${project}.example.test`,westDomain=`west-${project}.example.test`;
  const previewResponse=await request.post(`${imports}/preview`,{headers:write('access'),multipart:{file:{
    name:'wholesalers.csv',mimeType:'text/csv',buffer:Buffer.from(`Company,Website\nHarbour Foods,https://${eastDomain}\nHarbour Foods,https://${westDomain}\n`),
  }}});
  expect(previewResponse.status(),await previewResponse.text()).toBe(201);
  const {data:preview}=await previewResponse.json();
  const confirmed=await request.post(`${imports}/${preview.id}/confirm`,{headers:write('access'),
    data:{confirmation:true,preview_digest:preview.preview_digest}});
  expect(confirmed.status(),await confirmed.text()).toBe(200);
  const buyers=(await confirmed.json()).data.buyer_ids as string[];
  expect(buyers).toHaveLength(2);
  const accounts=[];
  for(const buyer of buyers){
    const response=await request.post(`${path}/prospect-links`,{headers:{...write('reviewer'),'If-Match':'"1"'},
      data:{buyer_id:buyer,reason:'Verified the legal company and exact domain in this project.'}});
    expect(response.status(),await response.text()).toBe(201);
    accounts.push((await response.json()).data);
  }
  const east=accounts.find(account=>account.domain===eastDomain);
  const west=accounts.find(account=>account.domain===westDomain);
  expect(east?.id).toBeTruthy();
  expect(west?.id).toBeTruthy();
  expect(east.id).not.toBe(west.id);
  const entry=(plan:string)=>`/app/market-plans?${scope}&plan=${plan}`;
  await signInWorkbench(page,false,'access',entry(direct));
  const panel=page.getByRole('region',{name:'Plan accounts',exact:true});
  const eastCard=panel.locator('article').filter({hasText:east.domain});
  const westCard=panel.locator('article').filter({hasText:west.domain});
  async function addEast(){
    await panel.getByRole('button',{name:'Add accounts',exact:true}).click();
    await expect(eastCard.getByRole('link',{name:'Open account',exact:true})).toHaveAttribute('href',new RegExp(`account=${east.id}$`));
    await expect(westCard.getByRole('link',{name:'Open account',exact:true})).toHaveAttribute('href',new RegExp(`account=${west.id}$`));
    await panel.getByLabel('Find accounts',{exact:true}).fill(east.domain);
    await panel.getByRole('button',{name:'Search',exact:true}).click();
    await expect(westCard).toHaveCount(0);
    await eastCard.getByRole('button',{name:'Add to plan',exact:true}).click();
    await expect(panel.getByText('Account added to this plan.',{exact:true})).toBeVisible();
    await panel.getByRole('button',{name:'Linked accounts',exact:true}).click();
    await expect(eastCard).toBeVisible();
    await expect(westCard).toHaveCount(0);
  }
  await addEast();
  await page.goto(entry(distributor));
  await expect(panel.getByText('No accounts are linked to this plan.',{exact:true})).toBeVisible();
  await addEast();
  const opportunityResponse=await request.post(`${path}/accounts/${east.id}/opportunities`,{
    headers:write('access'),data:{name:'Wholesale trial handoff',offer:'First 100 cartons',stage:'qualified',
      currency:'USD',next_action:'Confirm first shipment',owner_membership_id:owner},
  });
  expect(opportunityResponse.status(),await opportunityResponse.text()).toBe(201);
  const {data:opportunity}=await opportunityResponse.json();
  const dealPanel=page.getByRole('region',{name:'Accepted deals',exact:true});
  await dealPanel.getByRole('button',{name:'Propose accepted handoff',exact:true}).click();
  const proposed=dealPanel.getByRole('form',{name:'Propose accepted handoff',exact:true});
  await proposed.getByRole('combobox',{name:'Commercial account',exact:true}).selectOption(east.id);
  await proposed.getByRole('combobox',{name:'Opportunity',exact:true}).selectOption(opportunity.id);
  await proposed.getByLabel('Accepting person',{exact:true}).fill('Regional sales owner');
  await proposed.getByLabel('Handoff time in your time zone',{exact:true}).fill('2026-01-10T14:30');
  await proposed.getByLabel('Source reference',{exact:true}).fill('https://source.example.test/handoff/44');
  await proposed.getByLabel('Reason',{exact:true}).fill('Sales accepted the wholesale trial.');
  await proposed.getByRole('button',{name:'Save handoff',exact:true}).click();
  await expect(dealPanel.getByText('Awaiting handoff review · Opportunity revision 1',{exact:true})).toBeVisible();
  const paid=page.getByRole('region',{name:'Paid trials',exact:true});
  await expect(paid.getByText('Synthetic payment records · 0 / 3',{exact:true})).toBeVisible();
  await paid.getByRole('button',{name:'Propose trial verification',exact:true}).click();
  const trialForm=paid.getByRole('form',{name:'Propose trial verification',exact:true});
  await trialForm.getByRole('combobox',{name:'Commercial account',exact:true}).selectOption(east.id);
  await trialForm.getByRole('combobox',{name:'Opportunity',exact:true}).selectOption(opportunity.id);
  await trialForm.getByRole('combobox',{name:'Synthetic receipt',exact:true}).selectOption({label:'A1 · 2026-01-12'});
  await trialForm.getByLabel('Reason',{exact:true}).fill('Verify the synthetic trial receipt.');
  await trialForm.getByRole('button',{name:'Save trial verification',exact:true}).click();
  await expect(paid.getByText('Awaiting payment review · Opportunity revision 1',{exact:true})).toBeVisible();
  const reviewContext=await browser.newContext({baseURL,viewport:{width:390,height:844}});
  try{
    const reviewer=await reviewContext.newPage();
    await signInWorkbench(reviewer,false,'reviewer',entry(distributor));
    const payments=reviewer.getByRole('region',{name:'Paid trials',exact:true});
    await payments.getByRole('button',{name:'Review trial verification',exact:true}).click();
    const paymentReview=payments.getByRole('form',{name:'Review trial verification',exact:true});
    await paymentReview.getByLabel('Reason',{exact:true}).fill('Checked the fixture receipt and opportunity.');
    await paymentReview.getByRole('button',{name:'Save trial verification',exact:true}).click();
    await expect(payments.getByText('Synthetic payment records · 1 / 3',{exact:true})).toBeVisible();
    const ledger=reviewer.getByRole('region',{name:'Accepted deals',exact:true});
    await ledger.getByRole('button',{name:'Review handoff',exact:true}).click();
    const decision=ledger.getByRole('form',{name:'Review handoff',exact:true});
    await decision.getByLabel('Reason',{exact:true}).fill('Verified the accepting person and attached source.');
    await decision.getByRole('button',{name:'Save handoff',exact:true}).click();
    await expect(ledger.getByText('Accepted handoff · Opportunity revision 1',{exact:true})).toBeVisible();
    await expect(ledger.getByText('1',{exact:true})).toBeVisible();
    await ledger.getByRole('link',{name:'Open opportunity',exact:true}).click();
    await expect(reviewer).toHaveURL(new RegExp(`opportunity=${opportunity.id}`));
    const opportunities=reviewer.getByRole('region',{name:'Opportunities',exact:true});
    await expect(opportunities.getByRole('heading',{name:'Wholesale trial handoff',exact:true})).toBeVisible();
    const exactReview=opportunities.getByRole('link',{name:'Open handoff review',exact:true});
    await expect(exactReview).toBeVisible();
    await exactReview.click();
    await expect(reviewer).toHaveURL(/&handoff=[a-f0-9-]+/);
    await expect(ledger.getByRole('link',{name:'All handoffs',exact:true})).toBeVisible();
    await expect(ledger.getByRole('link',{name:'https://source.example.test/handoff/44',exact:true})).toBeVisible();
    await reviewer.reload();
    await expect(ledger.getByText('Accepted handoff · Opportunity revision 1',{exact:true})).toBeVisible();
    await expect(ledger.getByRole('button',{name:'Review handoff',exact:true})).toHaveCount(0);
  }finally{await reviewContext.close();}
  await page.goto(entry(direct));
  await expect(dealPanel.getByText('No handoff proposals yet.',{exact:true})).toBeVisible();
  await expect(paid.getByText('Synthetic payment records · 0 / 3',{exact:true})).toBeVisible();
  await eastCard.getByRole('button',{name:'Remove from plan',exact:true}).click();
  await expect(panel.getByText('Account removed from this plan.',{exact:true})).toBeVisible();
  await expect(panel.getByText('No accounts are linked to this plan.',{exact:true})).toBeVisible();

  const outcomes=`${workspaceApi}/projects/${project}/outcomes`;
  const occurred_at='2026-01-10T14:30:00Z';
  const eastEvent=await request.post(outcomes,{headers:write('access'),data:{buyer_id:east.buyer_id,
    occurred_at,stage:'opportunity',source:'manual',notes:'Initial stage for the east account.'}});
  expect(eastEvent.status(),await eastEvent.text()).toBe(201);
  const {id:eastEventId}=(await eastEvent.json()).data;
  const correction=await request.post(`${workspaceApi}/outcomes/${eastEventId}/corrections`,{
    headers:{...write('access'),'If-Match':'"1"'},data:{occurred_at,stage:'meeting',notes:'East distributor attended a meeting.',
      reason:'The call was a meeting before any deal acceptance.'},
  });
  expect(correction.status(),await correction.text()).toBe(201);
  const westEvent=await request.post(outcomes,{headers:write('access'),data:{buyer_id:west.buyer_id,
    occurred_at,stage:'reply',source:'manual',notes:'West distributor activity.'}});
  expect(westEvent.status(),await westEvent.text()).toBe(201);
  const directProgress=page.getByRole('region',{name:'Plan progress',exact:true});
  await expect(directProgress).toHaveCount(1);
  await directProgress.getByRole('button',{name:'Project outcomes',exact:true}).click();
  await expect(page.getByText('No project outcomes for these accounts.',{exact:true})).toBeVisible();

  const viewer=await browser.newContext({baseURL,viewport:{width:390,height:844}});
  try{
    const readOnly=await viewer.newPage();
    await signInWorkbench(readOnly,false,'viewer',entry(distributor));
    const linked=readOnly.getByRole('region',{name:'Plan accounts',exact:true});
    await expect(linked.getByText(east.domain,{exact:true})).toBeVisible();
    await expect(linked.getByRole('button',{name:/^(Add accounts|Remove from plan)$/})).toHaveCount(0);
    const progress=readOnly.getByRole('region',{name:'Plan progress',exact:true});
    await expect(progress.getByText('0 / 1',{exact:true})).toBeVisible();
    const trials=readOnly.getByRole('region',{name:'Paid trials',exact:true});
    await expect(trials.getByText('Synthetic payment records · 1 / 3',{exact:true})).toBeVisible();
    await expect(trials.getByRole('button',{name:/^(Propose trial verification|Review trial verification|Propose correction)$/})).toHaveCount(0);
    await progress.getByRole('button',{name:'Project outcomes',exact:true}).click();
    const corrected=progress.locator('article').filter({hasText:'East distributor attended a meeting.'});
    await expect(corrected).toContainText('Corrected outcome');
    await expect(corrected.getByRole('link',{name:'Open prospect',exact:true})).toHaveAttribute('href',new RegExp(`buyer=${east.buyer_id}$`));
    await expect(progress.getByText('Initial stage for the east account.',{exact:true})).toHaveCount(0);
    await expect(progress.getByText('West distributor activity.',{exact:true})).toHaveCount(0);
    await linked.getByRole('link',{name:'Open account',exact:true}).click();
    await expect(readOnly).toHaveURL(url=>url.pathname==='/app/accounts'&&url.searchParams.get('account')===east.id);
    await expect(readOnly.getByRole('region',{name:'Commercial account',exact:true})).toContainText(east.domain);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }finally{await viewer.close();}
});
