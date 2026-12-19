'use client'

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Download, RefreshCw, Trash2, TriangleAlert, X } from 'lucide-react'
import { PilotError, pilotRequest } from './sync'
import './admin.css'

type AdminStatus = {
  workspaceId: string
  revision: number
  plan: string
  seats: number
  seatLimit: number
  documents: number
  documentLimit: number
  monthlyAiBudgetUsd: number
  retentionDays: number
  queued: number
  running: number
  deadLetters: number
  workerHealthy: boolean
  paidFallback: boolean
  alerts: { key:string; severity:'critical'|'warning'|'info'; count:number }[]
  lastMaintenanceAt?: string|null
  retentionCounts?: { jobs:number; invitations:number; notifications:number }|null
  mailMode: 'capture'|'resend'
  mailSender?: string|null
  readiness: {
    database:boolean;workerHealthy:boolean;workerLastSeenAt?:string|null
    queued:number;running:number;delayedQueued:number;expiredRunning:number;deadLetters:number
  }
  recovery: {
    statusFileFound:boolean;lastBackupAt?:string|null;lastRestoreVerifiedAt?:string|null
    encryption?:string|null;checksum?:string|null;verified:boolean;overdue:boolean
    backupDestinationConfigured:boolean
  }
}

type SnapshotPreview = {
  format:string;rooms:number;documents:number;threads:number;approvedDrafts:number;approvedKnowledge:number
  containsSecrets:boolean;writePerformed:boolean
}
type ErrorCode = 'load'|'expired'|'forbidden'|'conflict'|'failed'|'invalid_snapshot'|'too_large'
type Busy = 'load'|'export'|'delete'|'retention'|'validate'|'import'|null
type Translate = (zh:string,en:string)=>string

function toErrorCode(error:unknown,fallback:ErrorCode):ErrorCode{
  if(error&&typeof error==='object'&&'status' in error){
    const status=(error as {status?:unknown}).status
    if(status===401)return 'expired'
    if(status===403)return 'forbidden'
    if(status===409)return 'conflict'
  }
  if(error instanceof PilotError&&error.message==='invalid_snapshot')return 'invalid_snapshot'
  if(error instanceof PilotError&&error.message==='too_large')return 'too_large'
  return fallback
}
function requestIdOf(error:unknown){return error instanceof PilotError?error.requestId??'':''}

function errorText(code:ErrorCode,t:Translate){
  if(code==='load')return t('未能載入工作區狀態。','Could not load workspace status.')
  if(code==='expired')return t('登入已過期，請重新登入。','Your session expired. Sign in again.')
  if(code==='forbidden')return t('只有工作區擁有人可以執行此操作。','Only the workspace owner can do this.')
  if(code==='conflict')return t('工作區已變更，請重新載入後再試。','The workspace changed. Reload and try again.')
  if(code==='invalid_snapshot')return t('快照格式無效或包含不應匯入嘅敏感欄位。','The snapshot is invalid or contains fields that must not be imported.')
  if(code==='too_large')return t('檔案超過 4 MB 上限。','The file exceeds the 4 MB limit.')
  return t('操作未能完成，請再試。','That action could not be completed. Try again.')
}

function formatUsd(value:number){
  return '$'+value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
}

function alertText(key:string,t:Translate){
  if(key==='worker_unhealthy')return t('工作服務未運作，佇列及自動清理暫停。','The worker is unavailable. Queues and automatic cleanup are paused.')
  if(key==='failed_jobs')return t('有文件工作需要重新排隊。','Some document jobs need a retry.')
  if(key==='stalled_jobs')return t('有文件工作滯留，請檢查。','Some document jobs are overdue.')
  if(key==='stalled_reviews')return t('有審閱超過兩日仍未完成。','Some reviews have waited over two days.')
  return t('需要檢查。','Needs attention.')
}

function exportFileName(name:string,revision:number){
  const stem=name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g,'-').replace(/\s+/g,' ').replace(/[. ]+$/g,'').slice(0,80)||'workspace'
  return `${stem}-r${revision}.json`
}

export function downloadJson(payload:unknown,filename:string){
  const blob=new Blob([JSON.stringify(payload,null,2)+'\n'],{type:'application/json'})
  const url=URL.createObjectURL(blob)
  const link=document.createElement('a')
  link.href=url
  link.download=filename
  link.style.display='none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(()=>URL.revokeObjectURL(url),1000)
}

export function WorkspaceAdmin({lang,name,onDeleted,workspaceId}:{lang:'zh'|'en';name:string;onDeleted:()=>void;workspaceId:string}){
  const t:Translate=(zh,en)=>lang==='zh'?zh:en
  const [status,setStatus]=useState<AdminStatus|null>(null)
  const [busy,setBusy]=useState<Busy>('load')
  const [error,setError]=useState<ErrorCode|null>(null)
  const [notice,setNotice]=useState<'exported'|null>(null)
  const [deleteError,setDeleteError]=useState<ErrorCode|null>(null)
  const [confirmName,setConfirmName]=useState('')
  const [cleanup,setCleanup]=useState<number>()
  const [correlation,setCorrelation]=useState('')
  const [snapshot,setSnapshot]=useState<unknown>()
  const [snapshotName,setSnapshotName]=useState('')
  const [preview,setPreview]=useState<SnapshotPreview|null>(null)
  const [importConfirmed,setImportConfirmed]=useState(false)
  const [importNotice,setImportNotice]=useState<'validated'|'imported'|null>(null)
  const [importError,setImportError]=useState<ErrorCode|null>(null)
  const [importCorrelation,setImportCorrelation]=useState('')
  const request=useRef(0)
  const dialog=useRef<HTMLDialogElement>(null)
  const confirmInput=useRef<HTMLInputElement>(null)
  const id=useId()
  const headingId=id+'-heading'
  const deleteTitleId=id+'-delete-title'
  const warningId=id+'-delete-warning'
  const confirmId=id+'-confirm'

  const loadStatus=useCallback(async(initial=false)=>{
    const current=++request.current
    if(!initial){
      setBusy('load');setError(null);setNotice(null);setCorrelation('')
    }
    try{
      const next=await pilotRequest<AdminStatus>('admin')
      if(current!==request.current)return
      if(next.workspaceId!==workspaceId){setStatus(null);setError('conflict');return}
      setStatus(next);setError(null)
    }catch(caught){
      if(current!==request.current)return
      setError(toErrorCode(caught,'load'));setCorrelation(requestIdOf(caught))
    }finally{
      if(current===request.current)setBusy(null)
    }
  },[workspaceId])

  useEffect(()=>{
    void loadStatus(true)
    return ()=>{request.current+=1}
  },[loadStatus])

  async function exportWorkspace(){
    if(!status||busy)return
    const snapshot=status
    setBusy('export');setError(null);setNotice(null);setCorrelation('')
    try{
      const payload=await pilotRequest<unknown>('admin/export',{
        workspaceId:snapshot.workspaceId,revision:snapshot.revision,
      })
      downloadJson(payload,exportFileName(name,snapshot.revision))
      setNotice('exported')
    }catch(caught){
      setError(toErrorCode(caught,'failed'));setCorrelation(requestIdOf(caught))
    }finally{
      setBusy(null)
    }
  }

  function openDelete(){
    if(!status||busy)return
    setConfirmName('');setDeleteError(null)
    dialog.current?.showModal()
    window.requestAnimationFrame(()=>confirmInput.current?.focus())
  }

  async function applyRetention(){
    if(!status||busy||!window.confirm(t(
      '永久清除過期嘅文件工作、已讀通知同失效邀請？對話同文件會保留。',
      'Permanently clear old finished jobs, read notifications and expired invites? Chats and documents are kept.'
    )))return
    setBusy('retention');setCleanup(undefined);setError(null);setCorrelation('')
    try{
      const result=await pilotRequest<Record<string,number>>('admin/retention',{
        workspaceId:status.workspaceId,revision:status.revision,
      })
      setCleanup(Object.values(result).reduce((total,value)=>total+value,0))
      await loadStatus()
    }catch(caught){setError(toErrorCode(caught,'failed'));setCorrelation(requestIdOf(caught))}
    finally{setBusy(null)}
  }

  function closeDelete(){
    if(busy==='delete')return
    dialog.current?.close()
  }

  async function deleteWorkspace(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!status||busy||confirmName!==name)return
    const snapshot=status
    setBusy('delete');setDeleteError(null)
    try{
      await pilotRequest<unknown>('admin/delete',{
        workspaceId:snapshot.workspaceId,revision:snapshot.revision,confirmName,
      })
      dialog.current?.close()
      onDeleted()
    }catch(caught){
      setDeleteError(toErrorCode(caught,'failed'));setCorrelation(requestIdOf(caught))
    }finally{
      setBusy(null)
    }
  }

  async function chooseSnapshot(file: File | undefined){
    if(!file||busy)return
    setSnapshot(undefined);setPreview(null);setImportConfirmed(false);setImportNotice(null)
    setImportError(null);setImportCorrelation('')
    if(file.size>4_000_000){setImportError('too_large');return}
    setSnapshotName(file.name);setBusy('validate')
    try{
      let parsed:unknown
      try{parsed=JSON.parse(await file.text())}
      catch{setImportError('invalid_snapshot');return}
      const checked=await pilotRequest<SnapshotPreview>('admin/import/validate',parsed as object)
      setSnapshot(parsed);setPreview(checked);setImportNotice('validated')
    }catch(caught){
      setImportError(toErrorCode(caught,'invalid_snapshot'));setImportCorrelation(requestIdOf(caught))
    }finally{setBusy(null)}
  }

  async function importSnapshot(){
    if(!status||!snapshot||!preview||!importConfirmed||busy)return
    if(status.revision!==0){setImportError('conflict');return}
    setBusy('import');setImportError(null);setImportCorrelation('');setImportNotice(null)
    try{
      await pilotRequest<unknown>('admin/import',{
        workspaceId:status.workspaceId,revision:status.revision,snapshot,
      })
      setImportNotice('imported');setStatus({...status,revision:1,documents:preview.documents})
      setSnapshot(undefined);setPreview(null);setImportConfirmed(false)
    }catch(caught){
      setImportError(toErrorCode(caught,'failed'));setImportCorrelation(requestIdOf(caught))
    }finally{setBusy(null)}
  }

  return <section className="bos-admin" aria-labelledby={headingId} aria-busy={busy!==null}
    lang={lang==='zh'?'zh-HK':'en'}>
    <header className="bos-admin-head">
      <div className="bos-admin-title">
        <h3 id={headingId}>{t('工作區管理','Workspace admin')}</h3>
        <p>{name}</p>
      </div>
      <button type="button" className="bos-admin-btn bos-admin-reload" disabled={busy!==null}
        onClick={()=>void loadStatus()}>
        <RefreshCw size={15} className={busy==='load'?'bos-admin-spin':undefined} aria-hidden="true"/>
        {t('重新載入','Reload')}
      </button>
    </header>
    {error&&<p role="alert" className="bos-admin-alert">{errorText(error,t)}
      {correlation&&<small className="bos-admin-request-id">Request ID · {correlation}</small>}</p>}
    {!status?(
      busy==='load'
        ?<p role="status" className="bos-admin-muted">{t('正在載入狀態…','Loading status…')}</p>
        :<button type="button" className="bos-admin-btn" onClick={()=>void loadStatus()}>{t('重試','Retry')}</button>
    ):<>
      {notice==='exported'&&<p role="status" className="bos-admin-ok">
        {t('已下載 JSON 匯出檔。','JSON export downloaded.')}
      </p>}
      <div className="bos-admin-meta">
        <span className="bos-admin-plan">{status.plan}</span>
        <span>{t('版本','Rev')} {status.revision}</span>
      </div>
      <div className="bos-admin-metrics">
        <div className="bos-admin-metric">
          <small>{t('席位','Seats')}</small>
          <b>{status.seats} / {status.seatLimit}</b>
        </div>
        <div className="bos-admin-metric">
          <small>{t('文件','Documents')}</small>
          <b>{status.documents} / {status.documentLimit}</b>
        </div>
        <div className="bos-admin-metric">
          <small>{t('每月 AI 預算','Monthly AI budget')}</small>
          <b>{formatUsd(status.monthlyAiBudgetUsd)}</b>
        </div>
        <div className="bos-admin-metric">
          <small>{t('工作紀錄保留期','Activity retention')}</small>
          <b>{lang==='zh'?`${status.retentionDays} 日`:
            `${status.retentionDays} ${status.retentionDays===1?'day':'days'}`}</b>
        </div>
        <div className="bos-admin-metric">
          <small>{t('工作服務','Worker')}</small>
          <b className="bos-admin-state" data-state={status.workerHealthy?'ok':'danger'}>
            {status.workerHealthy?t('正常','Healthy'):t('異常','Unavailable')}
          </b>
        </div>
        <div className="bos-admin-metric">
          <small>{t('付費後備','Paid fallback')}</small>
          <b className="bos-admin-state" data-state={status.paidFallback?'warn':'ok'}>
            {status.paidFallback?t('已啟用','On'):t('關閉','Off')}
          </b>
        </div>
        <div className="bos-admin-metric bos-admin-queue">
          <div>
            <small>{t('排隊中','Queued')}</small>
            <b>{status.queued}</b>
          </div>
          <div>
            <small>{t('執行中','Running')}</small>
            <b>{status.running}</b>
          </div>
          <div data-warn={status.deadLetters>0}>
            <small>{t('失敗工作','Dead letters')}</small>
            <b>{status.deadLetters}</b>
          </div>
        </div>
      </div>
      {status.alerts.length>0&&<div className="bos-admin-alerts" role="status">
        {status.alerts.map(alert=><p key={alert.key} data-severity={alert.severity}>
          {alertText(alert.key,t)}{alert.count>1?' · '+alert.count:''}
        </p>)}
      </div>}
      <section className="bos-admin-ops" aria-label={t('服務準備狀態','Service readiness')}>
        <h4>{t('服務準備狀態','Service readiness')}</h4>
        <ul>
          <li data-ok={status.readiness.database}><b>{t('資料庫','Database')}</b><span>{status.readiness.database?t('已連接','Connected'):t('不可用','Unavailable')}</span></li>
          <li data-ok={status.readiness.workerHealthy}><b>{t('背景工作服務','Worker')}</b><span>{status.readiness.workerHealthy?t('心跳正常','Heartbeat healthy'):t('心跳逾時','Heartbeat stale')}
            {status.readiness.workerLastSeenAt?' · '+new Date(status.readiness.workerLastSeenAt).toLocaleString():''}</span></li>
          <li data-ok={status.readiness.delayedQueued===0&&status.readiness.expiredRunning===0}><b>{t('佇列','Queue')}</b><span>{status.readiness.queued} {t('等候','queued')} · {status.readiness.running} {t('執行','running')} · {status.readiness.delayedQueued} {t('滯留','delayed')} · {status.readiness.expiredRunning} {t('租約過期','expired leases')}</span></li>
          <li data-ok={status.readiness.deadLetters===0}><b>{t('失敗工作','Dead letters')}</b><span>{status.readiness.deadLetters}</span></li>
        </ul>
        <h4>{t('備份與還原','Backup and recovery')}</h4>
        <ul>
          <li data-ok={status.recovery.verified&&!status.recovery.overdue}><b>{t('最近還原驗證','Last verified restore')}</b>
            <span>{status.recovery.lastRestoreVerifiedAt?new Date(status.recovery.lastRestoreVerifiedAt).toLocaleString():t('尚未有驗證紀錄','Not verified yet')}
              {status.recovery.overdue?t(' · 需要更新備份',' · refresh needed'):''}</span></li>
          <li data-ok={!!status.recovery.encryption}><b>{t('加密方式','Encryption')}</b><span>{status.recovery.encryption??t('未記錄','Not recorded')}</span></li>
          <li data-ok={!!status.recovery.checksum}><b>{t('校驗碼','Checksum')}</b><span>{status.recovery.checksum?status.recovery.checksum.slice(0,16)+'…':t('未記錄','Not recorded')}</span></li>
          <li data-ok={status.recovery.backupDestinationConfigured}><b>{t('獨立備份目的地','Independent backup destination')}</b>
            <span>{status.recovery.backupDestinationConfigured?t('已設定','Configured'):t('未設定','Not configured')}</span></li>
        </ul>
      </section>
      <section className="bos-admin-import" aria-label={t('從快照還原','Restore from snapshot')}>
        <h4>{t('從快照還原','Restore from snapshot')}</h4>
        <p className="bos-admin-muted">{t('只可匯入全新空工作區。匯入品牌、文件、知識答案、買家、商機及跟進；私人對話同草稿唔會匯入。','Only a fresh empty workspace can be imported. Brands, documents, knowledge answers, buyers, opportunities and follow-ups are restored; private conversations and drafts are not imported.')}</p>
        <label className="bos-admin-file">
          <span>{snapshotName||t('選擇 studio-workspace-v1 JSON','Choose studio-workspace-v1 JSON')}</span>
          <input type="file" accept=".json,application/json" disabled={busy!==null} onChange={event=>{
            const file=event.currentTarget.files?.[0];event.currentTarget.value='';void chooseSnapshot(file)
          }}/>
        </label>
        {busy==='validate'&&<p role="status" className="bos-admin-muted">{t('正在核對快照…','Validating snapshot…')}</p>}
        {importNotice==='validated'&&preview&&<p role="status" className="bos-admin-ok">{t('快照格式有效，未寫入任何資料。','Snapshot is valid. Nothing has been written.')}</p>}
        {preview&&<div className="bos-admin-preview">
          <b>{preview.format}</b>
          <span>{preview.rooms} {t('品牌','brands')} · {preview.documents} {t('文件','documents')} · {preview.approvedKnowledge} {t('已批准答案','approved answers')} · {preview.approvedDrafts} {t('已批准範本（不匯入）','approved drafts (excluded)')}</span>
          <span>{t('私人對話／草稿不會匯入：','Private conversations/drafts excluded:')} {preview.threads}</span>
          <span>{t('包含敏感欄位','Contains secrets')}：{preview.containsSecrets?t('是','Yes'):t('否','No')}</span>
        </div>}
        {preview&&status.revision!==0&&<p className="bos-admin-alert">{t('目前工作區唔係空白。請先建立並切換到新工作區。','This workspace is not empty. Create and switch to a fresh workspace first.')}</p>}
        {preview&&status.revision===0&&<label className="bos-admin-confirm-label">
          <span><input type="checkbox" checked={importConfirmed} disabled={busy!==null}
            onChange={event=>setImportConfirmed(event.target.checked)}/> {t('我確認匯入此新工作區；現有工作不會被覆蓋。','I confirm importing into this fresh workspace. Existing work is not overwritten.')}</span>
        </label>}
        {importError&&<p role="alert" className="bos-admin-alert">{errorText(importError,t)}
          {importCorrelation&&<small className="bos-admin-request-id">Request ID · {importCorrelation}</small>}</p>}
        {importNotice==='imported'&&<div role="status" className="bos-admin-ok">
          {t('匯入完成。請重新載入 BuyerOS 查看資料。','Import complete. Reload BuyerOS to view the data.')}
          <button type="button" className="bos-admin-btn" onClick={()=>window.location.reload()}>{t('重新載入','Reload')}</button>
        </div>}
        {preview&&status.revision===0&&<button type="button" className="bos-admin-btn" disabled={busy!==null||!importConfirmed}
          onClick={()=>void importSnapshot()}>{busy==='import'?t('匯入中…','Importing…'):t('匯入此新工作區','Import into this fresh workspace')}</button>}
      </section>
      <p className="bos-admin-muted">
        {t('最近自動清理','Last automatic cleanup')} · {status.lastMaintenanceAt?new Date(status.lastMaintenanceAt).toLocaleString():t('尚未執行','Not run yet')}
        {status.retentionCounts?` · ${t('工作','jobs')} ${status.retentionCounts.jobs} / ${t('邀請','invites')} ${status.retentionCounts.invitations} / ${t('通知','notices')} ${status.retentionCounts.notifications}`:''}
      </p>
      <p className="bos-admin-muted">
        {status.mailMode==='resend'
          ? t('邀請及復原電郵：已連接發送服務','Invitation and recovery email: provider connected')
          : t('邀請及復原電郵：本機擷取，未對外發送','Invitation and recovery email: captured locally, not sent')}
      </p>
      <p className="bos-admin-muted">{t('匯出品牌、文件、商機及已批准嘅電郵範本。','Export brands, documents, opportunities and approved email templates.')}</p>
      {cleanup!==undefined&&<p role="status">{t('已清除紀錄','Records cleared')} · {cleanup}</p>}
      <div className="bos-admin-actions">
        <button type="button" className="bos-admin-btn" disabled={busy!==null} onClick={()=>void applyRetention()}>
          {t('清理過期紀錄','Clear expired records')}
        </button>
        <button type="button" className="bos-admin-btn" disabled={busy!==null} onClick={()=>void exportWorkspace()}>
          <Download size={16} aria-hidden="true"/>
          {busy==='export'?t('匯出中…','Exporting…'):t('匯出 JSON','Export JSON')}
        </button>
        <button type="button" className="bos-admin-danger" disabled={busy!==null} onClick={openDelete}>
          <Trash2 size={16} aria-hidden="true"/>{t('永久刪除','Delete forever')}
        </button>
      </div>
    </>}
    <dialog ref={dialog} className="bos-admin-dialog" aria-labelledby={deleteTitleId} aria-describedby={warningId}
      onCancel={event=>{if(busy==='delete')event.preventDefault()}}
      onClose={()=>{setConfirmName('');setDeleteError(null)}}>
      <form className="bos-admin-dialog-body" onSubmit={deleteWorkspace}>
        <div className="bos-admin-dialog-head">
          <h3 id={deleteTitleId}>{t('永久刪除工作區？','Permanently delete workspace?')}</h3>
          <button type="button" className="bos-admin-close" disabled={busy==='delete'} onClick={closeDelete}
            aria-label={t('關閉','Close')}>
            <X size={17} aria-hidden="true"/>
          </button>
        </div>
        <p id={warningId} className="bos-admin-warning">
          <TriangleAlert size={17} aria-hidden="true"/>
          <span>{t('將永久刪除團隊存檔同成員資格。個人帳戶會保留。',
            'This permanently deletes the team archive and memberships. Personal accounts are kept.')}</span>
        </p>
        <label className="bos-admin-confirm-label" htmlFor={confirmId}>
          <span>{t('輸入工作區名稱確認','Type the workspace name to confirm')}</span>
          <b>{name}</b>
        </label>
        <input ref={confirmInput} id={confirmId} className="bos-admin-confirm-input" value={confirmName}
          onChange={event=>{setConfirmName(event.target.value);if(deleteError)setDeleteError(null)}}
          disabled={busy==='delete'} autoComplete="off" autoCapitalize="none" spellCheck={false}
          placeholder={t('輸入工作區名稱','Enter workspace name')}/>
        {deleteError&&<p role="alert" className="bos-admin-alert">{errorText(deleteError,t)}
          {correlation&&<small className="bos-admin-request-id">Request ID · {correlation}</small>}</p>}
        <div className="bos-admin-dialog-actions">
          <button type="button" className="bos-admin-btn" disabled={busy==='delete'} onClick={closeDelete}>
            {t('取消','Cancel')}
          </button>
          <button type="submit" className="bos-admin-danger bos-admin-danger-solid"
            disabled={busy==='delete'||confirmName!==name}>
            <Trash2 size={16} aria-hidden="true"/>
            {busy==='delete'?t('刪除中…','Deleting…'):t('永久刪除','Delete forever')}
          </button>
        </div>
      </form>
    </dialog>
  </section>
}
