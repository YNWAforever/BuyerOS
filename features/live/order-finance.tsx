'use client';
import {useEffect,useState} from 'react';
import {useWorkspaceSession} from '@/features/providers/workspace-session';
import {describeLiveError,LiveCancelled} from '@/services/live/client';
import {leadContext} from '@/services/live/lead-context';

type Currency='SGD'|'USD';
type Kind='orders'|'shipments'|'invoices'|'credits'|'payments'|'forecasts';
type SourceLine={line?:string;order_line?:string;sku?:string;unit?:string;ordered?:number;cancelled?:number;booked_minor?:number;quantity?:number;amount_minor?:number};
type Document={external_id:string;date:string;source_at:string;currency?:Currency;order?:string;invoice?:string;lines?:SourceLine[];amount_minor?:number};
type Period={start:string;end:string};
export type FinanceTotals={currency:Currency;forecast:number;booked:number;invoiced:number;credited:number;net_invoiced:number;collected:number};
type Order={id:string;currency:Currency;balance_minor:number;lines:{line:string;sku:string;unit:string;ordered:number;fulfilled:number;cancelled:number;outstanding:number}[]};
type Feed={label:string;status:'current'|'unavailable';confirmed_at:string|null;observed_at:string|null;revision:number|null;account_id:string;
  period:Period|null;report:{totals:FinanceTotals[];orders:Order[]}|null;evidence:Record<Kind,Document[]>|null};
const kinds:Record<Kind,string>={orders:'Order',shipments:'Shipment',invoices:'Invoice',credits:'Credit note',payments:'Payment',forecasts:'Forecast'};
const metrics={forecast:'Forecast',booked:'Booked',invoiced:'Invoiced',credited:'Credits',net_invoiced:'Net invoiced',collected:'Collected'} as const;
const metricKeys=Object.keys(metrics) as (keyof typeof metrics)[];
const zh:Record<string,string>={
  'Orders and finance':'訂單及財務','Fictional ERP and finance':'模擬 ERP 及財務系統','Last confirmed':'上次確認','Feed unavailable':'來源暫時無法連線',
  'No confirmed records yet.':'尚未有已確認的記錄。','Refresh':'重新載入','Reporting period':'報告期間','Start date':'開始日期','End date (exclusive)':'結束日期（不含當日）',
  'Apply period':'套用期間','Currency':'貨幣','Forecast':'預測','Booked':'已接單','Invoiced':'已開票','Credits':'貸項','Net invoiced':'淨開票額','Collected':'已收款',
  'No activity in this period.':'此期間沒有活動。','Order balances at confirmation':'確認時的訂單結餘','Cash balance due':'應收現金結餘',
  'SKU':'貨品編號','Line':'明細','Ordered':'已訂購','Fulfilled':'已交付','Cancelled':'已取消','Outstanding':'尚欠交付',
  'Order':'訂單','Shipment':'出貨單','Invoice':'發票','Credit note':'貸項通知單','Payment':'付款','Source records':'來源記錄',
  'Source time':'來源時間','Source revision':'來源修訂','Source document':'來源文件','Latest records':'最新記錄','Document date':'文件日期',
  'Expected close':'預計成交日期','Open account':'開啟帳戶','Loading…':'載入中…','Source unavailable':'來源記錄無法使用',
  'cartons':'紙箱','cases':'箱',
};

export function FinanceTotalsTable({totals,locale}:{totals:FinanceTotals[];locale:string}){
  const t=(s:string)=>locale==='zh-HK'?(zh[s]??s):s;
  if(!totals.length)return <p>{t('No activity in this period.')}</p>;
  return <div style={{overflowX:'auto'}}><table aria-label={t('Reporting period')}>
    <thead><tr><th scope="col">{t('Currency')}</th>{metricKeys.map(key=><th scope="col" key={key}>{t(metrics[key])}</th>)}</tr></thead>
    <tbody>{totals.map(row=><tr key={row.currency}><th scope="row">{row.currency}</th>{metricKeys.map(key=>
      <td key={key}>{new Intl.NumberFormat(locale,{style:'currency',currency:row.currency,currencyDisplay:'code'}).format(row[key]/100)}</td>)}</tr>)}</tbody>
  </table></div>;
}

export function OrderFinance({locale,revision,record,start,end}:{locale:string;revision:string|null;record:string|null;start:string|null;end:string|null}){
  const {client,session}=useWorkspaceSession(),{workspace,project}=session.current();
  const [data,setData]=useState<Feed|null>(null),[refresh,setRefresh]=useState(0),[error,setError]=useState('');
  const [draft,setDraft]=useState<Period|null>(null);
  const t=(s:string)=>locale==='zh-HK'?(zh[s]??s):s;
  const money=(value:number,currency:Currency)=>new Intl.NumberFormat(locale,{style:'currency',currency,currencyDisplay:'code'}).format(value/100);
  const time=(value:string)=><time dateTime={value}>{new Date(value).toLocaleString(locale)}</time>;
  useEffect(()=>{
    const controller=new AbortController(),ctx=leadContext(session,controller.signal),query=new URLSearchParams();
    if(start&&end){query.set('start',start);query.set('end',end);}
    if(revision)query.set('revision',revision);
    void ctx.getToken().then(token=>client.request<Feed>({path:`/v1/workspaces/${ctx.workspace}/projects/${ctx.project}/order-finance?${query}`,
      scope:ctx.identity,token,signal:ctx.signal})).then(result=>{
      if(ctx.isCurrent()&&!controller.signal.aborted){setData(result);setDraft(result.period);}
    }).catch(cause=>{if(ctx.isCurrent()&&!controller.signal.aborted&&!(cause instanceof LiveCancelled))setError(describeLiveError(cause));});
    return ()=>controller.abort();
  },[client,session,revision,start,end,refresh]);
  const params=new URLSearchParams({workspace:workspace!,project:project!});
  function route(values:Record<string,string>){return `/app/operations?${new URLSearchParams({...Object.fromEntries(params),...values})}#order-finance`;}
  const activePeriod=data?.period?{finance_start:data.period.start,finance_end:data.period.end}:{} as Record<string,string>;
  function sourceLink(kind:Kind,id:string){
    return <a href={route({...activePeriod,finance_record:`${kind}~${id}`,finance_revision:String(data?.revision)})}>{t(kinds[kind])} {id}</a>;
  }
  const [kind,id]=record?.split('~')??[];
  const selected=Object.hasOwn(kinds,kind)?data?.evidence?.[kind as Kind].find(doc=>doc.external_id===id):undefined;
  return <section id="order-finance" className="panel" aria-label={t('Orders and finance')}><h2>{t('Orders and finance')}</h2>
    <button type="button" onClick={()=>{setError('');setData(null);setRefresh(n=>n+1);}}>{t('Refresh')}</button>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p role="status">{t('Loading…')}</p>}
    {data&&<>
      <p>{t(data.label)}{data.confirmed_at&&<> · {t('Last confirmed')} {time(data.confirmed_at)} · {t('Source revision')} {data.revision}</>}</p>
      {data.status==='unavailable'&&<p role="status">{t('Feed unavailable')}{data.observed_at&&<> · {time(data.observed_at)}</>}</p>}
      {revision&&<a href={route(activePeriod)}>{t('Latest records')}</a>}
      {draft&&<form action="/app/operations" aria-label={t('Reporting period')}>
        <input type="hidden" name="workspace" value={workspace!}/><input type="hidden" name="project" value={project!}/>
        {revision&&<input type="hidden" name="finance_revision" value={revision}/>}
        <label>{t('Start date')} <input type="date" name="finance_start" required value={draft.start} onChange={event=>setDraft({...draft,start:event.target.value})}/></label>
        <label>{t('End date (exclusive)')} <input type="date" name="finance_end" required value={draft.end} onChange={event=>setDraft({...draft,end:event.target.value})}/></label>
        <button>{t('Apply period')}</button>
      </form>}
      {!data.report&&<p>{t('No confirmed records yet.')}</p>}
      {record&&!selected&&<p role="status">{t('Source unavailable')}</p>}
      {selected&&<section aria-label={t('Source document')}><h3>{t(kinds[kind as Kind])} {selected.external_id}</h3>
        <p>{t(kind==='forecasts'?'Expected close':'Document date')} · {selected.date} · {t('Source time')} {time(selected.source_at)}</p>
        {selected.order&&<p>{sourceLink('orders',selected.order)}</p>}
        {selected.invoice&&<p>{sourceLink('invoices',selected.invoice)}</p>}
        {selected.amount_minor!==undefined&&selected.currency&&<p>{money(selected.amount_minor,selected.currency)}</p>}
        {selected.lines&&<ul>{selected.lines.map(line=><li key={line.line??line.order_line}>
          {t('Line')} {line.line??line.order_line}{line.sku&&` · ${line.sku}`}
          {line.ordered!==undefined&&` · ${t('Ordered')} ${line.ordered} ${t(line.unit!)}`}
          {line.cancelled!==undefined&&line.cancelled>0&&` · ${t('Cancelled')} ${line.cancelled} ${t(line.unit!)}`}
          {line.quantity!==undefined&&` · ${t('Fulfilled')} ${line.quantity}`}
          {selected.currency&&(line.amount_minor??line.booked_minor)!==undefined&&` · ${money((line.amount_minor??line.booked_minor)!,selected.currency)}`}
        </li>)}</ul>}
      </section>}
      {data.report&&<>
        <FinanceTotalsTable totals={data.report.totals} locale={locale}/>
        <section aria-label={t('Order balances at confirmation')}><h3>{t('Order balances at confirmation')}</h3>
          <a href={`/app/accounts?${new URLSearchParams({...Object.fromEntries(params),account:data.account_id})}`}>{t('Open account')}</a>
          {data.report.orders.map(order=><article key={order.id}><h4>{sourceLink('orders',order.id)}</h4>
            <p>{t('Cash balance due')} · {money(order.balance_minor,order.currency)}</p>
            <div style={{overflowX:'auto'}}><table aria-label={order.id}>
              <thead><tr>{['Line','SKU','Ordered','Fulfilled','Cancelled','Outstanding'].map(label=><th scope="col" key={label}>{t(label)}</th>)}</tr></thead>
              <tbody>{order.lines.map(line=><tr key={line.line}><th scope="row">{line.line}</th><td>{line.sku}</td>
                {[line.ordered,line.fulfilled,line.cancelled,line.outstanding].map((qty,index)=><td key={index}>{qty} {t(line.unit)}</td>)}</tr>)}</tbody>
            </table></div>
          </article>)}
        </section>
        <section aria-label={t('Source records')}><h3>{t('Source records')}</h3><ul>{(Object.keys(kinds) as Kind[]).flatMap(type=>
          data.evidence?.[type].map(doc=><li key={`${type}/${doc.external_id}`}>{sourceLink(type,doc.external_id)} · {doc.date}</li>)??[],
        )}</ul></section>
      </>}
    </>}
  </section>;
}
