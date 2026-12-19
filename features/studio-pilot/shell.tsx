'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Globe2, LockKeyhole, Origami, X } from 'lucide-react'
import { GuidedWorkspace } from '../live/conversation/guided/workspace'
import { archiveFor, type Archive } from '../live/conversation/guided/session'
import rice from '../studio-preview/rice.jpg'
import type { AuthConfig, PilotAdapter, Snapshot } from './contracts'
import { createSync, PilotError, pilotRequest, readWorkspace, type SyncEvent } from './sync'
import './pilot.css'

const photo=typeof rice==='string'?rice:(rice as unknown as {src?:string}).src
type Lang=Archive['lang']
type Session={page:'studio';snapshot:Snapshot;generation:number;copy?:Archive;notice?:'remote'|'access'}
type Screen=Session|{page:'checking'|'leaving'|'retryLoad'|'retryLogout'|'login';message?:string}
type Navigate=(screen:Screen)=>void
const translate=(lang:Lang)=>(zh:string,en:string)=>lang==='zh'?zh:en

function Account({lang,switchLang,screen,navigate}:{
  lang:Lang;switchLang:()=>void;screen:Exclude<Screen,Session>;navigate:Navigate
}){
  const [register,setRegister]=useState(false)
  const [recover,setRecover]=useState(false)
  const [reset,setReset]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [auth,setAuth]=useState<AuthConfig|null>(null)
  const cohortLogin=typeof window!=='undefined'&&window.location.origin==='http://127.0.0.2:55227'
  const [authError,setAuthError]=useState(()=>typeof window==='undefined'?'':new URLSearchParams(window.location.search).get('auth_error')??'')
  const t=translate(lang)
  const submitLabel=recover?t('重設通行密語','Reset passphrase'):register?t('建立帳戶','Create account'):t('登入','Sign in')
  const leaving=screen.page==='leaving'||screen.page==='retryLogout'
  useEffect(()=>{
    let active=true
    void pilotRequest<AuthConfig>('auth/config').then(config=>{if(active)setAuth(config)}).catch(()=>{
      if(active)setAuth({hosted:false,provider:null,signInUrl:null,mailMode:'capture'})
    })
    return ()=>{active=false}
  },[])

  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(busy)return
    const data=new FormData(event.currentTarget)
    const name=String(data.get('name')).trim()
    const passphrase=String(data.get('passphrase'))
    if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/.test(name)){
      setError(t('請用 3 至 32 個英文字母或數字。首字之後可用點、底線及連字號。',
        'Use 3–32 letters or digits. Dots, underscores and hyphens are allowed after the first character.'))
      return
    }
    if(Array.from(passphrase).length<8||Array.from(passphrase).length>128){
      setError(t('通行密語須為 8 至 128 個字元。','Use 8–128 characters for your passphrase.'))
      return
    }
    setBusy(true)
    setError('')
    try{
      if(recover){
        await pilotRequest('recover',{name,passphrase,code:String(data.get('code')).trim()})
        setReset(true);setRecover(false);setBusy(false)
        return
      }
      if(register)await pilotRequest('register',{name,passphrase,role:data.get('role')})
      else await pilotRequest('login',{name,passphrase})
      navigate({page:'checking'})
    }catch(error){
      if(recover)setError(t('請核對別名同復原碼。','Check your alias and recovery code.'))
      else if(error instanceof PilotError&&error.status===401)setError(t('別名或通行密語不正確。','Incorrect alias or passphrase.'))
      else if(error instanceof PilotError&&error.status===409)setError(t('此別名已有人使用。','That alias is already taken.'))
      else setError(t('未能連線，請再試。','Unable to connect. Try again.'))
      setBusy(false)
    }
  }

  return <main className="pilot-account" lang={lang==='zh'?'zh-HK':'en'}>
    <div className="pilot-entry">
      <header>
        <strong><Origami size={30} strokeWidth={2.3}/>BuyerOS</strong>
        <button type="button" onClick={switchLang} aria-label={t('Switch to English','切換至繁體中文')}>
          <Globe2 size={16}/>{t('English','繁體中文')}
        </button>
      </header>
      <div className="pilot-fields">
        {screen.page==='login'?<>
          {auth?.hosted?<>
            <h1>{t('登入 BuyerOS','Sign in to BuyerOS')}</h1>
            <p className="pilot-hint">{t('使用機構帳戶繼續。','Continue with your organisation account.')}</p>
            {authError&&<p role="alert">{t('登入未能完成，請再試。','Sign-in could not be completed. Try again.')}</p>}
            {screen.message&&<p role="alert">{screen.message}</p>}
            <button type="button" className="pilot-primary" onClick={()=>{window.location.href=auth.signInUrl??'/api/pilot/auth/start'}}>
              {t('繼續使用','Continue with ')} {auth.provider}<ArrowRight size={18}/>
            </button>
            <p className="pilot-hint">{t('邀請會寄到你的已驗證電郵。','Invitations are delivered to your verified email.')}</p>
          </>:auth===null?<p role="status">{t('正在載入登入方式…','Loading sign-in…')}</p>:<>
          <h1>{recover?submitLabel:register?t('建立試用帳戶','Create a pilot account'):t('登入 BuyerOS','Sign in to BuyerOS')}</h1>
          <p className="pilot-hint">{recover?t('輸入已儲存嘅復原碼同新密語。所有裝置會登出。','Enter your saved code and a new passphrase. All sessions will end.'):
            reset?t('已重設，請重新登入。','Passphrase reset. Sign in again.'):
            register?t('揀一個新別名同測試專用密語。呢個帳戶只用於今次試用。','Choose a new alias and a passphrase just for this pilot.'):
            cohortLogin?t('五人離線試用。請用主持提供嘅代號登入。只用測試資料，唔會呼叫模型或寄出電郵。','Five-person offline pilot. Use the sign-in provided by your facilitator. Use test data only. No model calls or outgoing email.'):
            t('第一次試用？請先建立獨立測試帳戶，原有 BuyerOS 帳戶無法喺度登入。','First visit? Create a separate test account for this pilot. Your live BuyerOS sign-in stays separate.')}</p>
          <form key={recover?'recover':'login'} onSubmit={submit} aria-busy={busy}>
            <div>
              <label htmlFor="pilot-name">{t('別名','Alias')}</label>
              <input id="pilot-name" name="name" autoComplete="username" autoCapitalize="none" spellCheck={false}
                minLength={3} maxLength={32} required placeholder={t('3 至 32 個字元','3–32 characters')}/>
            </div>
            <div>
              <label htmlFor="pilot-passphrase">{recover?t('新通行密語','New passphrase'):t('通行密語','Passphrase')}</label>
              <input id="pilot-passphrase" name="passphrase" type="password" autoComplete={register?'new-password':'current-password'}
                minLength={8} maxLength={128} required placeholder={t('8 至 128 個字元','8–128 characters')}/>
            </div>
            {recover&&<div>
              <label htmlFor="pilot-code">{t('一次性復原碼','One-time recovery code')}</label>
              <input id="pilot-code" name="code" required autoComplete="off" type="password" maxLength={128} minLength={32}/>
            </div>}
            {register&&<div>
              <label htmlFor="pilot-role">{t('角色','Role')}</label>
              <select id="pilot-role" name="role" defaultValue="operator">
                <option value="operator">{t('操作員','Operator')}</option>
                <option value="viewer">{t('檢視者','Viewer')}</option>
              </select>
            </div>}
            {(error||screen.message)&&<p role="alert">{error||screen.message}</p>}
            <button className="pilot-primary" disabled={busy}>{busy?t('請稍候…','Please wait…'):submitLabel}<ArrowRight size={18}/></button>
          </form>
          {!recover&&!cohortLogin&&<p className="pilot-switch">{register?t('已有帳戶？','Already registered?'):t('未有帳戶？','New to BuyerOS?')}
            <button type="button" disabled={busy} onClick={()=>{setRegister(!register);setReset(false);setError('')}}>
              {register?t('登入','Sign in'):t('建立帳戶','Create account')}
            </button>
          </p>}
          {!register&&<p className="pilot-switch"><button type="button" disabled={busy}
            onClick={()=>{setRecover(!recover);setError('');setReset(false)}}>
            {recover?t('返回登入','Back to sign in'):t('使用復原碼','Use a recovery code')}
          </button></p>}
          </>}
        </>:screen.page==='retryLoad'||screen.page==='retryLogout'?<>
          <p role="alert">{leaving?t('未能確認登出，請重試。','Sign-out could not be confirmed. Try again.'):
            t('未能載入工作區。','Could not load your workspace.')}</p>
          <button className="pilot-primary" onClick={()=>navigate({page:leaving?'leaving':'checking'})}>{t('重試','Retry')}</button>
        </>:<p role="status">{leaving?t('正在登出…','Signing out…'):t('正在開啟工作區…','Opening workspace…')}</p>}
      </div>
      <footer><LockKeyhole size={15}/>{auth?.hosted?t('機構帳戶登入 · 請只用測試資料','Hosted organisation sign-in · Use test data only'):t('本機獨立測試環境 · 請只用測試資料','Isolated local pilot · Use test data only')}</footer>
    </div>
    <div className="pilot-photo" style={{backgroundImage:'url("'+photo+'")'}}>
      <p>{t('由揀買家，到寫好第一封信。','From a shortlist to your first email.')}</p>
    </div>
  </main>
}

function Connected({session,lang,navigate,setLang}:{
  session:Session;lang:Lang;navigate:Navigate;setLang:(lang:Lang)=>void
}){
  const {snapshot,copy}=session
  const {actor,workspace,projects}=snapshot
  const [initial]=useState(()=>snapshot.archive??{...archiveFor(projects,lang),lang})
  const [status,setStatus]=useState<PilotAdapter['status']>('saved')
  const [error,setError]=useState('')
  const [notice,setNotice]=useState(session.notice)
  const [reloading,setReloading]=useState(false)
  const dialog=useRef<HTMLDialogElement>(null)
  const t=translate(lang)
  const [sync]=useState(()=>createSync(snapshot,(event:SyncEvent)=>{
    if(event.type==='status'){
      setStatus(event.status)
      setError(event.message==='invalid_archive'?t('修改未能通過驗證。請修正後重試。','Check your changes and retry.'):
        event.message==='too_large'?t('資料太大，請縮短內容後重試。','Reduce the size of your changes and retry.'):'')
    }else if(event.type==='end'){
      const message=event.reason==='expired'?t('登入已過期，請重新登入。','Your session expired. Sign in again.'):
        event.reason==='changed'?t('帳戶已更改，請重新登入。','The account changed. Sign in again.'):
          t('已停止存取此工作區。','Workspace access was denied.')
      navigate({page:'login',message})
    }else{
      const next=event.snapshot
      if(next.archive)setLang(next.archive.lang)
      navigate({page:'studio',generation:session.generation+1,snapshot:next,
        notice:event.reason==='reload'?undefined:event.reason,
        copy:event.reason==='remote'?copy:event.copy})
    }
  }))

  useEffect(()=>{
    const check=()=>{void sync.check()}
    const visible=()=>{if(!document.hidden)check()}
    const warn=(event:BeforeUnloadEvent)=>{
      if(!sync.dirty()&&!copy)return
      event.preventDefault()
      event.returnValue=true
    }
    const timer=setInterval(check,30000)
    window.addEventListener('focus',check)
    window.addEventListener('pageshow',check)
    window.addEventListener('beforeunload',warn)
    document.addEventListener('visibilitychange',visible)
    return ()=>{
      clearInterval(timer)
      window.removeEventListener('focus',check)
      window.removeEventListener('pageshow',check)
      window.removeEventListener('beforeunload',warn)
      document.removeEventListener('visibilitychange',visible)
      sync.close()
    }
  },[sync,copy])

  async function signOut(){
    if(status==='saving'){
      try{await sync.flush()}catch{return}
    }
    if((sync.dirty()||copy)&&!window.confirm(t('登出會清除未同步的修改和本機副本。繼續？',
      'Signing out clears unsynced changes and local copies. Continue?')))return
    sync.close()
    navigate({page:'leaving'})
  }
  async function reload(keep:boolean){
    setReloading(true)
    setError('')
    try{await sync.reload(keep)}
    catch{setError(t('未能重新載入，請再試。','Could not reload. Try again.'))}
    finally{setReloading(false)}
  }
  const pilot:PilotAdapter={
    live:snapshot.live,
    initial,canWrite:['operator','reviewer','workspace_admin'].includes(actor.role),role:actor.role,status,
    checkAccess:sync.checkAccess,
    stamped:sync.stamped,
    change:archive=>{setLang(archive.lang);sync.change(archive)},
    plan:sync.plan,signOut,retry:()=>{void sync.flush().catch(()=>{})},
    mailbox:sync.mailbox,
    documents:sync.documents,
    workspaces:sync.workspaces,
    collaboration:sync.collaboration,
    insights:sync.insights,
    knowledgeImpact:sync.knowledgeImpact,
    loadDemo:sync.loadDemo,
    onboarding:sync.onboarding,
    brandKits:sync.brandKits,
  }

  return <div className="pilot-session" lang={lang==='zh'?'zh-HK':'en'}>
    <div className="pilot-alerts">
      {status==='offline'?<div role="alert">
        <span>{error||t('未能同步，請重試。','Could not sync. Try again.')} {sync.dirty()&&
          t('未儲存的修改只會保留在此分頁。','Unsaved changes are only in this tab.')}</span>
        <button onClick={pilot.retry}>{t('重試','Retry')}</button>
      </div>:status==='conflict'?<div role="alert">
        <span>{error||t('另一裝置已更新工作區。重新載入會捨棄此處的修改。','Another device updated this workspace. Reloading discards your edits.')}</span>
        <button disabled={reloading} onClick={()=>reload(false)}>{t('重新載入','Reload')}</button>
        {sync.dirty()&&<button disabled={reloading} onClick={()=>reload(true)}>{t('保留本機副本','Keep local copy')}</button>}
      </div>:notice&&<div role="status">
        <span>{notice==='access'?t('存取權限已更改，已重新載入可用資料。','Access changed. Permitted records have been reloaded.'):
          t('已載入另一裝置的修改。','Changes from another device loaded.')}</span>
        <button aria-label={t('關閉','Dismiss')} onClick={()=>setNotice(undefined)}><X size={16}/></button>
      </div>}
      {copy&&<div role="status">
        <span>{t('未同步的副本只保留在此分頁，重新整理或登出即清除。','Your unsynced copy stays in this tab until refresh or sign-out.')}</span>
        <button onClick={()=>dialog.current?.showModal()}>{t('檢視本機副本','View local copy')}</button>
        <dialog ref={dialog} aria-labelledby="pilot-copy">
          <h2 id="pilot-copy">{t('未同步的本機副本','Unsynced local copy')}</h2>
          <textarea readOnly aria-labelledby="pilot-copy" onCopy={event=>event.preventDefault()}
            value={workingText(copy,t('未有工作文字','No working text in this brand.'))}/>
          <button onClick={()=>dialog.current?.close()}>{t('關閉','Close')}</button>
        </dialog>
      </div>}
    </div>
    <GuidedWorkspace actor={actor.id} workspace={workspace} user={actor.name}
      photo={initial.onboarding?.mode==='clean'?undefined:photo} projects={projects} pilot={pilot} models={snapshot.models}
      workspaceId={snapshot.workspaceId} workspaceName={snapshot.workspaceName} workspaceRole={snapshot.actor.workspaceRole}
      workspaces={snapshot.workspaces} members={snapshot.members}/>
  </div>
}

function workingText(copy:Archive,empty:string){
  const room=copy.rooms.find(r=>r.brand.id===copy.current)
  if(!room)return empty
  const entries=new Set<string>()
  for(const task of room.fresh?[room.fresh,...room.threads]:room.threads){
    if(task.compose)entries.add([task.title,task.compose].filter(Boolean).join('\n'))
    for(const draft of [task.working,...Object.values(task.pending??{})]){
      if(draft)entries.add([draft.subject,draft.body].join('\n\n'))
    }
  }
  return entries.size?[room.brand.name,...entries].join('\n\n──────────\n\n'):empty
}

export function PilotShell(){
  const [lang,setLang]=useState<Lang>(()=>typeof navigator!=='undefined'&&/^zh\b/i.test(navigator.language)?'zh':'en')
  const [screen,navigate]=useState<Screen>({page:'checking'})
  const page=screen.page
  useEffect(()=>{
    if(page!=='checking'&&page!=='leaving')return
    const controller=new AbortController()
    const {signal}=controller
    async function refresh(){
      try{
        if(page==='leaving'){
          await pilotRequest('logout',{},signal)
          if(!signal.aborted)navigate({page:'login'})
        }else{
          const snapshot=await readWorkspace(signal)
          if(signal.aborted)return
          if(snapshot.archive)setLang(snapshot.archive.lang)
          navigate({page:'studio',generation:0,snapshot})
        }
      }catch(error){
        if(signal.aborted)return
        if(error instanceof PilotError&&error.status===401)navigate({page:'login'})
        else if(page==='leaving')navigate({page:'retryLogout'})
        else if(error instanceof PilotError&&error.status===403)navigate({page:'login',message:error.message})
        else navigate({page:'retryLoad'})
      }
    }
    void refresh()
    return ()=>controller.abort()
  },[page])

  return screen.page==='studio'
    ?<Connected key={screen.generation} session={screen} lang={lang} setLang={setLang} navigate={navigate}/>
    :<Account key={screen.page} screen={screen} lang={lang} switchLang={()=>setLang(lang==='zh'?'en':'zh')} navigate={navigate}/>
}
