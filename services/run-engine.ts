import type {Store} from './contracts';
import {base} from '@/data/demo/fixtures';
export function advanceRun(old:Store,id:string):Store{
  const r=old.runs.find(x=>x.id===id);
  if(!r||r.status!=='Running')return old;
  const nextStage=r.stage+1,cost=nextStage>=3?.6:0;
  const spent=old.costs.filter(c=>c.eventId.startsWith(r.id+':')).reduce((a,c)=>a+c.amount,0);
  let stage=nextStage,status='Running';
  const count=nextStage<3?0:Math.min(r.target??24,nextStage===3?8:nextStage===4?16:24);
  if(spent+cost>r.budget){status='Paused at budget cap';stage=r.stage;}
  else if(r.scenario==='Provider unavailable'&&nextStage===2)status='Provider unavailable';
  else if(r.scenario==='Partial failure'&&nextStage===4)status='Failed';
  else if(nextStage>=6){status='Completed';stage=6;}
  const eventId=r.id+':'+stage;
  const chargedCost=status==='Paused at budget cap'?0:cost;
  const countAfter=status==='Paused at budget cap'?r.count:count;
  return {...old,runs:old.runs.map(x=>x.id===r.id?{...x,stage,status,count:countAfter,rawCount:countAfter===24?26:countAfter}:x),
    costs:chargedCost&&!old.costs.some(x=>x.eventId===eventId)?[...old.costs,{...base,id:eventId,eventId,category:stage===3?'Discovery':stage===4?'Extraction':'Assessment',amount:chargedCost,currency:'USD'}]:old.costs};
}
export function cancelRun(s:Store,id:string):Store{return {...s,runs:s.runs.map(r=>r.id===id&&r.status==='Running'?{...r,status:'Cancelled'}:r)}}
export function retryRun(s:Store,id:string):Store{return {...s,runs:s.runs.map(r=>r.id===id&&['Failed','Cancelled','Provider unavailable'].includes(r.status)?{...r,status:'Running',scenario:'Retry sample'}:r)}}
