'use client';
import {useEffect,useState,type ReactNode} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {describeLiveError,LiveCancelled} from '@/services/live/client';
import {leadContext} from '@/services/live/lead-context';
import {FinanceTotalsTable,type FinanceTotals} from './order-finance';

type Period={start:string;end:string};
type Marketing={period:Period;zone:string;as_of:string;scheduled:number;accepted:number;suppressed:number;awaiting_receipt:number;pending:number;replied:number};
type Sales={label:string;period:Period|null;status:'current'|'unavailable';confirmed_at:string|null;revision:number|null;
  report:{totals:FinanceTotals[];confirmed_orders:number;orders_awaiting_fulfilment:number}|null};
type Report=Marketing|Sales;
type View='summary'|'marketing'|'sales';
const labels={summary:'Summary',marketing:'Marketing',sales:'Sales & delivery'} as const;
const zh:Record<string,string>={
  'Overview views':'總覽檢視','Summary':'摘要','Marketing':'市場推廣','Sales & delivery':'銷售及交付','Start date':'開始日期',
  'End date (exclusive)':'結束日期（不含當日）','Apply period':'套用期間','Reset period':'重設期間',
  'Campaign deliveries and replies':'推廣活動傳送及回覆','Scheduled messages':'已排程訊息','Provider accepted':'供應商已接納',
  'Suppressed':'已停止傳送','Awaiting receipt':'等待回條','Pending':'待處理','Accepted messages with a reply':'已接納並收到回覆的訊息',
  'No messages were scheduled in this period.':'此期間沒有排程訊息。','Source':'來源','Fictional email provider':'模擬電郵供應商',
  'Messages due in this period, with their latest status.':'此期間到期的訊息及其最新狀態。','As of':'截至',
  'Open Outreach':'開啟聯絡準備','Fictional ERP and finance':'模擬 ERP 及財務系統','Last confirmed':'上次確認',
  'Feed unavailable':'來源暫時無法連線','No confirmed records yet.':'尚未有已確認的記錄。',
  'Confirmed orders awaiting fulfilment':'已確認且尚欠交付的訂單','Open order and finance evidence':'開啟訂單及財務證據','Loading…':'載入中…','Refresh':'重新載入',
};

export function OverviewReports({children,locale,marketing,sales,requested,start,end}:{children:ReactNode;locale:string;
  marketing:boolean;sales:boolean;requested:string|null;start:string|null;end:string|null}){
  const {session}=useWorkspaceSession(),{workspace,project}=session.current();
  const scope={workspace:workspace!,project:project!};
  const t=(key:string)=>locale==='zh-HK'?(zh[key]??key):key;
  const view:View=requested==='marketing'&&marketing?'marketing':requested==='sales'&&sales?'sales':'summary';
  const tabs:View[]=['summary',...(marketing?['marketing' as const]:[]),...(sales?['sales' as const]:[])];
  return <>
    {tabs.length>1&&<nav className="inline" style={{flexWrap:'wrap'}} aria-label={t('Overview views')}>
      {tabs.map(tab=><a key={tab} aria-current={tab===view?'page':undefined} href={`/app/overview?${new URLSearchParams({...scope,view:tab})}`}>
        {tab===view?<strong>{t(labels[tab])}</strong>:t(labels[tab])}</a>)}
    </nav>}
    {view==='summary'?children:<ReportPanel key={`${view}:${start}:${end}`} {...{view,start,end,locale,scope,t}}/>}
  </>;
}

function ReportPanel({view,start,end,locale,scope,t}:{view:Exclude<View,'summary'>;start:string|null;end:string|null;locale:string;
  scope:{workspace:string;project:string};t:(key:string)=>string}){
  const {client,session}=useWorkspaceSession();
  const [data,setData]=useState<Report|null>(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
  const [draft,setDraft]=useState<Period>({start:start??'',end:end??''});
  useEffect(()=>{
    const controller=new AbortController(),ctx=leadContext(session,controller.signal),query=new URLSearchParams();
    if(start)query.set('start',start);
    if(end)query.set('end',end);
    if(view==='sales')query.set('summary','true');
    const endpoint=view==='marketing'?'email-campaigns/overview':'order-finance';
    void ctx.getToken().then(token=>client.request<Report>({path:`/v1/workspaces/${ctx.workspace}/projects/${ctx.project}/${endpoint}?${query}`,
      scope:ctx.identity,token,signal:ctx.signal})).then(report=>{
      if(ctx.isCurrent()&&!controller.signal.aborted){setData(report);if(report.period)setDraft(report.period);}
    }).catch(cause=>{if(ctx.isCurrent()&&!controller.signal.aborted&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return ()=>controller.abort();
  },[view,start,end,client,session,refresh]);
  const time=(value:string)=><time dateTime={value}>{new Date(value).toLocaleString(locale)}</time>;
  const number=(value:number)=>value.toLocaleString(locale);
  const marketing=data&&'scheduled' in data?data:null;
  const sales=data&&'report' in data?data:null;
  const title=t(labels[view]);
  const overviewQuery=new URLSearchParams({...scope,view});
  const financeQuery=new URLSearchParams(scope);
  if(sales?.period){financeQuery.set('finance_start',sales.period.start);financeQuery.set('finance_end',sales.period.end);}
  if(sales?.revision)financeQuery.set('finance_revision',String(sales.revision));
  return <section className="panel" aria-label={title}><h2>{title}</h2>
    <form action="/app/overview">
      {Array.from(overviewQuery,([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}
      <label>{t('Start date')} <input name="report_start" type="date" required value={draft.start} onChange={event=>setDraft({...draft,start:event.target.value})}/></label>
      <label>{t('End date (exclusive)')} <input name="report_end" type="date" required value={draft.end} onChange={event=>setDraft({...draft,end:event.target.value})}/></label>
      <button>{t('Apply period')}</button> {(start||end)&&<a href={`/app/overview?${overviewQuery}`}>{t('Reset period')}</a>}
    </form>
    {error&&<p role="alert">{error} <button type="button" onClick={()=>{setError('');setRefresh(n=>n+1);}}>{t('Refresh')}</button></p>}
    {!data&&!error&&<p role="status">{t('Loading…')}</p>}
    {marketing&&<>
      <p>{t('Source')} · {t('Fictional email provider')} · {marketing.zone} · {t('As of')} {time(marketing.as_of)}</p>
      {!marketing.scheduled?<p>{t('No messages were scheduled in this period.')}</p>:<>
        <p>{t('Messages due in this period, with their latest status.')}</p>
        <dl aria-label={t('Campaign deliveries and replies')}>
          <dt>{t('Scheduled messages')}</dt><dd>{number(marketing.scheduled)}</dd>
          <dt>{t('Provider accepted')}</dt><dd>{number(marketing.accepted)} / {number(marketing.scheduled)}</dd>
          <dt>{t('Pending')}</dt><dd>{number(marketing.pending)}</dd>
          <dt>{t('Awaiting receipt')}</dt><dd>{number(marketing.awaiting_receipt)}</dd>
          <dt>{t('Suppressed')}</dt><dd>{number(marketing.suppressed)}</dd>
          <dt>{t('Accepted messages with a reply')}</dt><dd>{marketing.accepted?`${number(marketing.replied)} / ${number(marketing.accepted)}`:'—'}</dd>
        </dl>
      </>}
      <a href={`/app/outreach?${new URLSearchParams(scope)}`}>{t('Open Outreach')}</a>
    </>}
    {sales&&<>
      <p>{t('Source')} · {t(sales.label)}{sales.confirmed_at&&<> · {t('Last confirmed')} {time(sales.confirmed_at)}</>}</p>
      {sales.status==='unavailable'&&<p role="status">{t('Feed unavailable')}</p>}
      {sales.report?<>
        <FinanceTotalsTable totals={sales.report.totals} locale={locale}/>
        {sales.report.confirmed_orders>0&&<p>{t('Confirmed orders awaiting fulfilment')} · {number(sales.report.orders_awaiting_fulfilment)} / {number(sales.report.confirmed_orders)}</p>}
        <a href={`/app/operations?${financeQuery}#order-finance`}>{t('Open order and finance evidence')}</a>
      </>:<p>{t('No confirmed records yet.')}</p>}
    </>}
  </section>;
}
