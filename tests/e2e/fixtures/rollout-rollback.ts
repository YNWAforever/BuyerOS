import {randomUUID} from 'node:crypto';
import {expect,type APIRequestContext,type Page} from '@playwright/test';
import {project,workspace} from './workbench-auth';

const fixture='http://127.0.0.1:8000';
const scope=`workspace=${workspace}&project=${project}`;
const root=`${fixture}/v1/workspaces/${workspace}/projects/${project}`;
const headers=(actor:string)=>({Authorization:`Bearer fixture-${actor}`,'Idempotency-Key':randomUUID()});

export async function prepareRollback(request:APIRequestContext, legacyLeadRoot:string){
  async function get(url:string){
    const response=await request.get(url,{headers:headers('viewer')});
    expect(response.ok(),await response.text()).toBe(true);
    return (await response.json()).data;
  }
  async function post(url:string,data:unknown,actor='reviewer'){
    const response=await request.post(url,{headers:headers(actor),data});
    expect(response.ok(),await response.text()).toBe(true);
    return response.json();
  }
  const capability=`${legacyLeadRoot}/sales-tasks/capability`;
  expect((await get(capability)).admission_enabled).toBe(true);
  async function campaign(local_time:string,subject:string){
    const id=randomUUID(),url=`${root}/email-campaigns/${id}`;
    const draft={audience:'direct',sender:'pilot',template:'intro',subject,body:'Hello {{name}}, about your sample order.',local_time,zone:'Asia/Singapore'};
    let version=0,digest:string|null=null;
    for(const action of ['save','submit','approve','schedule']){
      ({version,digest}=(await post(url,{action,expected_version:version,digest,draft:action==='save'?draft:null})).data);
    }
    const data=await get(url);
    return {id,url,request:data.deliveries[0].request_id};
  }
  const inFlight=await campaign('2020-01-02T09:30','In-flight order for {{company}}');
  const pending=await campaign('2020-01-03T09:30','Pending order for {{company}}');
  const send=(at:string,delay=false)=>post(`${fixture}/fixture/advance-campaign-dispatch?${new URLSearchParams({at,delay_ack:String(delay)})}`,{},'admin');
  expect((await send('2020-01-02T02:00:00Z',true)).results).toEqual(['unknown']);
  const commercial=`${root}/commercial/accounts`;
  const {id:account}=(await get(commercial)).items.find((row:{display_name:string})=>row.display_name==='Harbour Supply');
  const match=`${commercial}/${account}/crm-match`;
  const current=await get(match);
  await post(match,{external_id:'sg-103',source_revision:1,local_digest:current.local_digest,
    expected_version:current.current_version,reason:'Compare the Singapore company registry before handoff.'});
  async function crm(name:string){
    const opportunities=`${commercial}/${account}/opportunities`;
    const {id}=(await post(opportunities,{name,offer:'Wholesale cartons',currency:'SGD',stage:'proposal',next_action:'Check shipment',
      owner_membership_id:'e0000000-0000-4000-8000-000000000003'},'admin')).data;
    const url=`${match}/opportunities/${id}/handoff`;
    const approval=(await post(url,{digest:(await get(url)).digest,link_id:null})).data;
    return {url,request:approval.request_id,advance:()=>post(`${fixture}/fixture/crm-handoff/${account}/${id}/${approval.request_id}`,{},'admin')};
  }
  const sentCrm=await crm('In-flight deal'),pendingCrm=await crm('Queued deal');
  expect((await sentCrm.advance()).state).toBe('unknown');
  const denied=await request.post(`${fixture}/fixture/rollout-rollback`,{headers:headers('reviewer')});
  expect(denied.status()).toBe(403);
  await post(`${fixture}/fixture/rollout-rollback`,{},'admin');
  await post(`${fixture}/fixture/rollout-rollback`,{},'admin');
  expect((await get(capability)).admission_enabled).toBe(false);

  return {
    async verify(page:Page){
      const result=(await send('2020-01-03T02:00:00Z')).results;
      expect([...result].sort()).toEqual(['accepted','paused']);
      expect((await send('2020-01-03T02:00:00Z')).results).toEqual(['paused']);
      const delivered=(await get(inFlight.url)).deliveries;
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toMatchObject({request_id:inFlight.request,state:'accepted'});
      expect(delivered[0].event_id).toBe(`accepted-${inFlight.request}`);
      expect((await get(pending.url)).deliveries[0]).toMatchObject({request_id:pending.request,state:'prepared',event_id:null});
      expect((await sentCrm.advance()).state).toBe('accepted');
      expect((await sentCrm.advance()).state).toBe('accepted');
      expect((await pendingCrm.advance()).state).toBe('paused');
      expect((await get(sentCrm.url)).handoff).toMatchObject({request_id:sentCrm.request,state:'accepted',
        remote_deal_id:expect.stringMatching(new RegExp(`${sentCrm.request}$`))});
      expect((await get(pendingCrm.url)).handoff).toMatchObject({request_id:pendingCrm.request,state:'queued',remote_deal_id:null});
      await page.goto(`/app/outreach?${scope}&campaign=${pending.id}`);
      const panel=page.getByRole('region',{name:/^(Email campaigns|電郵推廣活動)$/});
      await expect(panel.getByText(/^(Simulated dispatch paused|模擬傳送已暫停)$/)).toBeVisible();
      const delivery=panel.getByRole('region',{name:/^(Delivery status|傳送狀態)$/});
      await delivery.locator('summary').filter({hasText:/prepared|待傳送/}).click();
      await expect(delivery.getByText(new RegExp(pending.request))).toBeVisible();
      const proof=await request.get(`${fixture}/fixture/lead-counts`);
      expect(await proof.json()).toMatchObject({fixture_only:true,provider_operations:0,send_events:0});
    },
  };
}
