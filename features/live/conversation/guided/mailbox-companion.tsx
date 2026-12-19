'use client'

import {useEffect,useState} from 'react'
import {ArrowUpRight,Check,Inbox,Mail,RefreshCw,ShieldCheck,Trash2} from 'lucide-react'
import type {Studio} from './use-studio'
import type {MailboxStatus} from '../../../studio-pilot/contracts'
import {pendingMailbox,type MailboxItem} from './inbox'
import './mailbox-companion.css'

function date(value:string){
  const parsed=new Date(value)
  return Number.isNaN(parsed.getTime())?'':new Intl.DateTimeFormat('en-GB',
    {day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(parsed)
}

function InboxRecord({s,item,account}:{s:Studio;item:MailboxItem;account:string}){
  const {t,all}=s
  const buyer=all.find(value=>value.id===item.buyerId)
  const options=all.filter(value=>value.eligibility==='accepted'&&!value.unclassified&&value.version)
  const [picked,setPicked]=useState(buyer?.id??'')
  return <article className="gm-item">
    <header><span className={buyer?'gm-matched':'gm-unmatched'}>{buyer?buyer.name:t('未配對','Unmatched')}</span>
      <time>{date(item.receivedAt)}</time></header>
    <h4>{item.subject||t('無主旨','No subject')}</h4>
    <p>{item.senderName?item.senderName+' · ':''}{item.sender}</p>
    {buyer?<div className="gm-actions">
      <button className="g-primary" onClick={()=>void s.reviewMailbox(item.id)}><Mail size={15}/>{t('分析回覆','Analyze reply')}</button>
      <a className="g-link" href={'https://mail.google.com/mail/u/?authuser='+encodeURIComponent(account)+'#all/'+encodeURIComponent(item.threadId)}
        target="_blank" rel="noreferrer">{t('喺 Gmail 開啟','Open in Gmail')}<ArrowUpRight size={14}/></a>
      <button className="g-link" onClick={()=>s.dismissMailbox(item.id)}>{t('略過','Dismiss')}</button>
    </div>:<div className="gm-assign">
      <label>{t('確認買家','Confirm buyer')}<select value={picked} aria-label={t('買家 '+item.sender,'Buyer for '+item.sender)}
        onChange={e=>setPicked(e.target.value)}>
        <option value="">{t('請揀買家','Select a buyer')}</option>
        {options.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}
      </select></label>
      <button className="g-btn" disabled={!picked} onClick={()=>s.confirmMailboxEmail(item.id,picked)}>
        <Check size={15}/>{t('確認電郵','Confirm email')}</button>
      <button className="g-link" onClick={()=>s.dismissMailbox(item.id)}><Trash2 size={14}/>{t('略過','Dismiss')}</button>
    </div>}
  </article>
}

export function MailboxCompanion({s}:{s:Studio}){
  const {t,room}=s
  const [status,setStatus]=useState<MailboxStatus>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState(()=>new URLSearchParams(window.location.search).get('mailbox')==='error'?
    t('Google 授權未完成。','Google authorization was not completed.'):'')
  const [revoke,setRevoke]=useState(false)
  const [load]=useState(()=>s.mailboxStatus)
  const loadError=t('未能讀取 Gmail 連線狀態。','Could not read the Gmail connection status.')
  const items=pendingMailbox(room)
  useEffect(()=>{
    let live=true
    void load().then(value=>{if(live)setStatus(value)}).catch(()=>{if(live)setError(loadError)})
    return ()=>{live=false}
  },[load,loadError])
  async function run(action:()=>Promise<void>){
    setBusy(true);setError('')
    try{await action()}catch{setError(t('Gmail 操作未能完成，請再試。','The Gmail action did not complete. Try again.'))}
    finally{setBusy(false)}
  }
  async function connect(){
    await run(async()=>{const url=await s.startMailbox();window.location.assign(url)})
  }
  async function sync(){
    await run(async()=>{await s.syncMailbox();const next=await s.mailboxStatus();setStatus(next)})
  }
  async function disconnect(){
    if(revoke&&!window.confirm(t('撤銷 Google 授權可能會令同一專案嘅其他應用程式中斷連線。確定繼續？',
      'Revoke this Google project’s grants? This can disconnect other apps in the project for your account.')))return
    await run(async()=>{
      const result=await s.disconnectMailbox(revoke)
      setStatus(await s.mailboxStatus())
      if(revoke&&!result.revoked)setError(t('已中斷本機連線，但 Google 未確認撤銷授權。',
        'Disconnected locally. Google did not confirm revocation.'))
    })
  }
  if(!status&&!error)return <p role="status">{t('檢查 Gmail 連線…','Checking Gmail connection…')}</p>
  if(status&&!status.configured)return <div className="gm-setup">
    <ShieldCheck size={24}/><h3>{t('Gmail 連線尚未設定','Gmail is not configured')}</h3>
    <p>{t('管理員需要先建立只讀 Gmail OAuth 用戶端，呢個試點唔會要求密碼。',
      'An administrator must configure a read-only Gmail OAuth client. This pilot never asks for your Google login credential.')}</p>
    <code>BUYEROS_GMAIL_CLIENT_ID</code><code>BUYEROS_GMAIL_CLIENT_SECRET</code>
    <small>{t('權限只限讀取，亦只會同步最近 30 日。','Access is read-only and limited to the last 30 days.')}</small>
  </div>
  if(status&&!status.connected)return <div className="gm-setup">
    <Mail size={24}/><h3>{t('連接 Gmail','Connect Gmail')}</h3>
    <p>{t('Google 會要求整個 Gmail 信箱嘅唯讀權限。連接後要由你手動同步，最多讀取最近 30 日嘅 20 個對話嘅寄件者、主旨同日期。',
      'Google requests read-only access to your mailbox. Each manual sync checks sender, subject and date for up to 20 threads from the last 30 days.')}</p>
    <small>{t('只會喺你揀選已配對嘅回覆後讀取內文。唔會寄出或修改電郵。請用一般瀏覽器完成 Google 登入。',
      'Message text is fetched when you open a matched reply. No mail is sent or changed. Use a regular browser for Google sign-in.')}</small>
    <button className="g-primary" disabled={busy} onClick={()=>void connect()}>{t('連接只讀 Gmail','Connect read-only Gmail')}</button>
    {error&&<small role="alert">{error}</small>}
  </div>
  if(!status)return <p role="alert">{error||t('未能讀取 Gmail 連線狀態。','Could not read the Gmail connection status.')}</p>
  return <div className="gm-inbox">
    <div className="gm-status"><ShieldCheck size={15}/><span>{status.account??t('Gmail 已連接','Gmail connected')}</span>
      <small>{t('只讀','Read only')}</small></div>
    <div className="gm-actions">
      <button className="g-btn" disabled={busy} onClick={()=>void sync()}><RefreshCw size={15}/>{t('同步收件箱','Sync inbox')}</button>
      <button className="g-link" disabled={busy} onClick={()=>void disconnect()}>{t('中斷連線','Disconnect')}</button>
    </div>
    <details><summary>{t('Google 授權選項','Google access options')}</summary>
      <p>{t('中斷連線會清除本機憑證。已匯入嘅紀錄會保留。','Disconnect removes local tokens. Imported records remain in the private pilot.')}</p>
      <label><input type="checkbox" checked={revoke} onChange={event=>setRevoke(event.target.checked)}/>
        {t('一併撤銷呢個專案嘅 Google 授權，可能影響其他應用程式。','Also revoke this project’s Google grants, which can affect other apps.')}</label>
    </details>
    <p className="g-muted">{t('同步只會取得寄件者、主旨同日期。唔會寄出、刪除或修改郵件。',
      'Sync fetches sender, subject and date. It never sends, deletes or changes mail.')}</p>
    {error&&<p role="alert" className="g-plan-error">{error}</p>}
    {!items.length?<div className="gm-empty"><Inbox size={22}/><strong>{t('收件箱暫時冇待核對回覆','No inbox replies need review')}</strong></div>:
      <div className="gm-list">{items.map(item=><InboxRecord key={item.id} s={s} item={item} account={status.account??''}/>)}</div>}
  </div>
}
