'use client';
import {useEffect,useLayoutEffect, useRef, useState,useSyncExternalStore} from 'react';
import {flushSync} from 'react-dom';
import {navigationSnapshot,serverNavigationSnapshot,subscribeNavigation,startNavigation,completeNavigationAt} from '@/services/live/navigation-state';
import {usePathname, useRouter, useSearchParams} from 'next/navigation';
import {useWorkspaceSession, useSessionSnapshot} from '@/features/providers/workspace-session';
import {toWorkspaces, toProjects, toIcpVersions, type LiveWorkspace, type LiveProject} from '@/services/live/mapping';
import {LiveCancelled, LiveError, describeLiveError} from '@/services/live/client';
import {loadSelection, readAllPages} from '@/services/live/selection-read';
import {readDraftApproval} from '@/services/live/work-queue';
import {LiveProfilePanel} from './profile';
import {LiveUnavailable} from './unavailable';
import {LiveBuyers} from './buyers';
import {LiveCommercial} from './commercial';
import {LiveMarketPlans} from './market-plans';
import {LiveOfferWizard} from './offer-wizard';
import {LiveProjectManager} from './project-manager';
import {LivePolicySettings} from './policy-settings';
import {LiveSettings} from './settings';
import {BusinessUnitPlanning} from './business-unit-planning';
import {EmailCampaigns} from './email-campaigns';
import {CampaignReplies} from './campaign-replies';
import {LiveOperations} from './operations';
import {OrderFinance} from './order-finance';
import {LiveWorkQueue} from './overview';
import {OverviewReviewQueue} from './overview-review';
import {OverviewReports} from './overview-reports';
import {LiveResults,LiveUsage} from './results';
import {LiveRunProgress} from './run-progress';
import {LiveDraftEditor} from './drafts';
import {LeadPreparationsPanel} from './lead-workflow/preparations-panel';
import {LeadProgressPanel} from './lead-workflow/progress-panel';
import {PilotBudgetPanel} from './lead-workflow/budget-panel';
import {LiveNavigation} from './navigation';
import {ProjectSearch} from './project-search';
import {OfferDocumentDetailRoute} from './offer-document-detail';
import {LiveBrand, LiveFrame, LiveTopbar} from './shell';
import {ProjectFields, ScopeSwitcher} from './scope-switcher';
import {AccountMenu} from './account-menu';
import {conversationHomeEnabled, discussionForPath, isLiveOverviewRoute,applyConversationNavigationScope,navigateLocalDiscussion} from './conversation-home';
import {LiveConversation} from './discussion-workspace';
import {useSalesCapability,salesCapabilityShell,salesCapabilityText} from './sales-skills/capability';
import {SalesDocuments} from './sales-skills/documents';
import {documentsForPath} from './conversation-home';
import {ShieldCheck} from 'lucide-react';
import {zh} from '@/locales';
import {liveZh} from './locale';
import {cachedWorkspaces, clearScopeCache, rememberProjects, rememberWorkspaces} from './scope-cache';

type LoadState<T> = {kind:'loading'} | {kind:'ready'; items:T[]} | {kind:'error'; message:string};
const clearedProjectRecords={profile:null,buyer:null,account:null,opportunity:null,plan:null,handoff:null,draft:null,draft_job:null,approval:null,bulk_job:null,bulk_manifest:null,
  discussion:null,discussion_version:null,preparation:null,revision:null,source_preparation:null,source_revision:null,campaign:null,campaign_revision:null,message:null,reply:null,finance_record:null,finance_revision:null,finance_start:null,finance_end:null,view:null,report_start:null,report_end:null,document:null,export:null,list_id:null,run_id:null,
  owner_membership_id:null,evidence_retrieved_after:null,review:null,offset:null,position:null,return_buyer:null,return_position:null,research_profile:null,contact_job:null,buyer_import:null,buyer_import_project:null,lead_owner:null};
function requested(key: string): string | null {return new URLSearchParams(window.location.search).get(key);}
function updateUrl(router: ReturnType<typeof useRouter>, changes: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key,value] of Object.entries(changes)) if (value) url.searchParams.set(key,value); else url.searchParams.delete(key);
  // Scope selection is a same-document query change; write it synchronously so the
  // following project load cannot read a stale query during a workspace switch.
  void router;
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}
export function LiveWorkspace() {
  const {session, client, auth, authError, authBootstrap, draftRecovery} = useWorkspaceSession();
  const snapshot = useSessionSnapshot();
  const router = useRouter(), pathname = usePathname() || '/app';
  const conversationEnabled=conversationHomeEnabled(process.env.NEXT_PUBLIC_CONVERSATION_HOME);
  const capability=useSalesCapability(client,session,conversationEnabled);
  const shell=salesCapabilityShell(conversationEnabled,capability);
  // Explicit discussion links use the conversation API's own membership and thread checks.
  // Workspace home still follows the separate sales admission decision.
  const linkedDiscussion=pathname.startsWith('/app/discussions/')&&!!discussionForPath(pathname,conversationEnabled);
  const conversationHome=shell==='conversation'||linkedDiscussion;
  const capabilityBlocked=!linkedDiscussion&&(shell==='checking'||shell==='unavailable');
  const discussion=discussionForPath(pathname,conversationHome);
  const overviewRoute=isLiveOverviewRoute(pathname,conversationHome)&&!capabilityBlocked;
  const searchParams=useSearchParams();
  const reviewHandoff=pathname==='/app/overview'&&searchParams.get('review')==='1';
  const requestedProfile=searchParams.get('profile');
  const setupProfile=pathname==='/app/runs'?searchParams.get('research_profile'):null;
  const [workspaces, setWorkspaces] = useState<LoadState<LiveWorkspace>>({kind:'loading'});
  const [projects, setProjects] = useState<LoadState<LiveProject>>({kind:'loading'});
  const [selectionError, setSelectionError] = useState('');
  const [workspaceRefresh,setWorkspaceRefresh]=useState(0);
  const [accessError,setAccessError]=useState('');
  const [accessCheck,setAccessCheck]=useState<string|null>(null);
  const [lastChecked,setLastChecked]=useState<{identity:string;time:string}|null>(null);
  const [diagnostic,setDiagnostic]=useState<{identity:string;text:string;result:'copying'|'copied'|'failed'}|null>(null);
  const hydratedIdentity=useRef<string|null>(null);
  useEffect(() => {
    if (!snapshot.authenticated) {hydratedIdentity.current=null;return;}
    const identity=session.identity();
    if (!identity||hydratedIdentity.current===identity) return;
    hydratedIdentity.current=identity;
    // Paint the last observed scope immediately; the reads below still revalidate it.
    const cachedRows=cachedWorkspaces(identity);
    if (cachedRows?.length) queueMicrotask(()=>setWorkspaces(previous=>previous.kind==='ready'?previous:{kind:'ready',items:cachedRows}));
  }, [session,snapshot.authenticated,snapshot.identity]);
  const accessChecking=accessCheck===snapshot.identity;
  const checkingAccess=useRef(false),allowAutoSelection=useRef(true),pendingAccessCheck=useRef<string|null>(null);
  const [projectRefresh, setProjectRefresh] = useState(0);
  const opening=useSyncExternalStore(subscribeNavigation,navigationSnapshot,serverNavigationSnapshot);
  useLayoutEffect(()=>{
    if(opening)completeNavigationAt(pathname,window.location.pathname);
  },[opening,pathname]);

  const beginNavigation=(href:string)=>{
    const target=new URL(href,window.location.origin);
    if(target.origin===window.location.origin&&target.pathname!==pathname)flushSync(()=>startNavigation(href));
  };
  const beginRef=useRef(beginNavigation);
  useEffect(()=>{beginRef.current=beginNavigation;});
  useEffect(()=>{
    const start=(event:Event)=>{
      const href=(event as CustomEvent<{href?:unknown}>).detail?.href;
      if(typeof href==='string')beginRef.current(href);
    };
    window.addEventListener('buyeros:navigationstart',start);
    return()=>window.removeEventListener('buyeros:navigationstart',start);
  },[]);

  const signInMain=useRef<HTMLElement>(null);
  useEffect(()=>{
    if(!snapshot.authenticated&&authBootstrap.kind==='ready')signInMain.current?.focus();
  },[snapshot.authenticated,authBootstrap.kind]);
  useEffect(()=>{
    const restoreScope=()=>{
      const current=session.current();
      if(current.workspace===requested('workspace')&&current.project===requested('project'))return;
      // A URL is not membership authority. Clear the prior scope immediately,
      // then let the existing current-membership/project loaders validate it.
      session.next({workspace:null,project:null});setSelectionError('');setProjects({kind:'loading'});
      setWorkspaceRefresh(value=>value+1);
    };
    window.addEventListener('popstate',restoreScope);
    window.addEventListener('buyeros:location',restoreScope);
    return()=>{window.removeEventListener('popstate',restoreScope);window.removeEventListener('buyeros:location',restoreScope);};
  },[session]);

  const [locale, setLocale] = useState<'en'|'zh-HK'>('en');
  const [prefVersion,setPrefVersion]=useState(1),[localeSaving,setLocaleSaving]=useState(false),[localeError,setLocaleError]=useState('');
  const [localeReadyFor,setLocaleReadyFor]=useState<string|null>(null);
  const manualLocale = useRef(false);
  useEffect(()=>{try {const saved=localStorage.getItem('buyeros.locale');if(saved==='en'||saved==='zh-HK'){manualLocale.current=true;queueMicrotask(()=>setLocale(saved));}}catch {/* Locale storage is optional. */}},[]);
  const t = (value:string) => locale === 'zh-HK' ? (liveZh[value] || zh[value] || value) : value;
  const localizeError=(message:string)=>{const [guidance,id]=message.split(' Request ID: ');return t(guidance)+(id?` ${t('Request ID')}: ${id}`:'');};
  useEffect(() => {document.documentElement.lang=locale;},[locale]);
  const workspace = snapshot.scope.workspace, project = snapshot.scope.project;
  const authorized = workspaces.kind === 'ready' && workspaces.items.some(item => item.id === workspace);
  const localeReady = authorized && snapshot.authenticated && localeReadyFor === snapshot.identity;
  const projectKnown = projects.kind === 'ready' && projects.items.some(item => item.id === project);
  const projectActive = projects.kind === 'ready' && projects.items.find(item=>item.id===project)?.status === 'active';
  const roles = workspaces.kind === 'ready' ? workspaces.items.find(item=>item.id===workspace)?.roles || [] : [];
  const canCreate = roles.some(role=>['operator','workspace_admin'].includes(role));
  const canEdit = roles.some(role=>['operator','workspace_admin'].includes(role));
  const canApprove = roles.some(role=>['reviewer','workspace_admin'].includes(role));
  const canBuyerEdit = roles.some(role=>['operator','reviewer','workspace_admin'].includes(role));
  const canArchive = roles.includes('workspace_admin');
  useEffect(()=>{
    if(!authorized||!workspace||!snapshot.authenticated)return;
    const own=new AbortController(),identity=session.identity(),token=session.token();if(!token)return;
    void client.request<{locale:'en'|'zh-HK';version:number}>({path:`/v1/workspaces/${workspace}/preferences`,token,scope:identity,
      signal:AbortSignal.any([own.signal,session.controller().signal])}).then(value=>{
      if(!own.signal.aborted&&session.isCurrent(identity)){if(!manualLocale.current)setLocale(value.locale);setPrefVersion(value.version);setLocaleReadyFor(identity);setLocaleError('');}
    }).catch(error=>{if(!own.signal.aborted&&session.isCurrent(identity)&&!(error instanceof LiveCancelled))setLocaleError(describeLiveError(error));});
    return()=>own.abort();
  },[authorized,workspace,snapshot.authenticated,snapshot.identity,client,session]);
  async function updateLocale(value:'en'|'zh-HK'){
    manualLocale.current=true;setLocale(value);
    try {localStorage.setItem('buyeros.locale',value);}catch {/* Display locale works without storage. */}
    if(!localeReady||!workspace||localeSaving)return;
    const identity=session.identity(),token=session.token();if(!token)return;
    setLocaleSaving(true);setLocaleError('');
    try{
      const updated=await client.request<{locale:'en'|'zh-HK';version:number}>({path:`/v1/workspaces/${workspace}/preferences`,
        method:'PATCH',token,scope:identity,body:{locale:value},ifMatch:`"${prefVersion}"`,idempotencyKey:crypto.randomUUID()});
      if(session.isCurrent(identity))setPrefVersion(updated.version);
    }catch(error){if(session.isCurrent(identity)&&!(error instanceof LiveCancelled))setLocaleError(describeLiveError(error));}
    finally{setLocaleSaving(false);}
  }
  function retryAccess(){
    if(checkingAccess.current)return;
    checkingAccess.current=true;setAccessCheck(session.identity());setDiagnostic(null);
    setSelectionError('');setAccessError('');
    // Preserve a legitimate member's editor while checking; a failed read is not revocation.
    setWorkspaces(current=>current.kind==='ready'?current:{kind:'loading'});
    setWorkspaceRefresh(value=>value+1);
    setProjectRefresh(value=>value+1);
  }
  useEffect(()=>client.subscribeAccessDenied((event,path)=>{
    if(!session.isCurrent(event.scope)||event.workspace!==session.current().workspace)return;
    if(session.current().project && path.split('?')[0]!==`/v1/workspaces/${event.workspace}/projects`)
      setProjectRefresh(value=>value+1);
    if(checkingAccess.current){pendingAccessCheck.current=event.scope;return;}
    checkingAccess.current=true;
    setWorkspaceRefresh(value=>value+1);
  }),[client,session]);
  // The server snapshot stays false so the first HTML keeps the select disabled.
  // A native change before React attaches its handler otherwise loses the user's
  // language choice when the sign-in route opens (notably Firefox/WebKit).
  const interactionReady=useSyncExternalStore(()=>()=>{},()=>true,()=>false);
  const languagePicker=<label>{t('Language')} <select aria-label={t('Language')} value={locale} onChange={e=>void updateLocale(e.target.value as 'en'|'zh-HK')} disabled={localeSaving||!interactionReady||authBootstrap.kind==='initializing'}><option value="en">English</option><option value="zh-HK">繁體中文</option></select></label>;
  async function copyDiagnostics(){
    const identity=session.identity();
    const message=workspaces.kind==='error'?workspaces.message:accessError;
    const requestId=message.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)?.[0]??null;
    // Allow-listed support fields only: no token, OAuth code, email or user claims.
    const text=JSON.stringify({request_id:requestId,time:lastChecked?.identity===identity?lastChecked.time:new Date().toISOString(),
      workspace_id:workspace,project_id:project,login_method:auth?.provider??'neon'},null,2);
    setDiagnostic({identity,text,result:'copying'});
    try {
      if(!navigator.clipboard?.writeText)throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      if(session.isCurrent(identity))setDiagnostic({identity,text,result:'copied'});
    } catch {
      if(session.isCurrent(identity))setDiagnostic({identity,text,result:'failed'});
    }
  }
  useEffect(() => {
    if (!snapshot.authenticated) return;
    const own = new AbortController(),identity=session.identity();
    checkingAccess.current=true;
    queueMicrotask(()=>{if(!own.signal.aborted)setAccessCheck(identity);});
    const signal = AbortSignal.any([session.controller().signal, own.signal]);
    void loadSelection(client,session,'/v1/workspaces',toWorkspaces,signal).then(items => {
      if (own.signal.aborted || !session.isCurrent(identity)) return;
      setAccessError('');setWorkspaces({kind:'ready',items});rememberWorkspaces(identity,items);
      const current=session.current().workspace;
      if(current&&!items.some(item=>item.id===current)){
        allowAutoSelection.current=false;setSelectionError('Workspace not found (404)');
        setProjects({kind:'loading'});setLocaleReadyFor(null);setLocaleError('');
        updateUrl(router,{workspace:null,project:null,profile:null,bulk_job:null,bulk_manifest:null,draft:null,draft_job:null});
        session.next({workspace:null,project:null});return;
      }
      const target = requested('workspace');
      if (target && !items.some(item => item.id === target)) {setSelectionError('Workspace not found (404)'); return;}
      if (!target && items.length === 1 && allowAutoSelection.current) {session.next({workspace:items[0].id,project:null}); updateUrl(router,{workspace:items[0].id,project:null});}
      else if (target && current !== target) session.next({workspace:target,project:null});
    }).catch(error => {
      if (own.signal.aborted || !session.isCurrent(identity) || error instanceof LiveCancelled) return;
      if (error instanceof LiveError && error.status === 401) {session.setToken(undefined);return;}
      const message=describeLiveError(error);setAccessError(message);
      setWorkspaces(previous=>previous.kind==='ready'?previous:{kind:'error',message});
    }).finally(()=>{
      if(own.signal.aborted||!session.isCurrent(identity))return;
      checkingAccess.current=false;
      setAccessCheck(null);setLastChecked({identity,time:new Date().toISOString()});
      const followup=pendingAccessCheck.current===identity;pendingAccessCheck.current=null;
      if(followup)setWorkspaceRefresh(value=>value+1);
    });
    return () => own.abort();
  }, [client,router,session,snapshot.authenticated,snapshot.scope.actor,snapshot.identity,workspaceRefresh]);
  useEffect(() => {
    if (!snapshot.authenticated || !workspace || !authorized) return;
    const own = new AbortController();
    const signal = AbortSignal.any([session.controller().signal, own.signal]);
    const identity=session.identity();
    const apply=(items:LiveProject[]) => {
      setProjects({kind:'ready',items});
      const target = requested('project');
      if (target && !items.some(item => item.id === target)) {
        setSelectionError('Project not found (404)');
        if (session.current().project) session.next({project:null});
        return;
      }
      setSelectionError(previous=>previous==='Project not found (404)'?'':previous);
      if (target && session.current().project !== target) session.next({project:target});
      else if (!target && items.length === 1) {session.next({project:items[0].id}); updateUrl(router,{project:items[0].id});}
    };
    // A bookmarked project may have lost its grant since the last visit.
    void loadSelection(client,session,`/v1/workspaces/${encodeURIComponent(workspace)}/projects`,toProjects,signal).then(items => {
      if (own.signal.aborted) return;
      rememberProjects(identity,workspace,items);
      apply(items);
    }).catch(error => {if (own.signal.aborted || error instanceof LiveCancelled) return; if (error instanceof LiveError && error.status === 401) {session.setToken(undefined);return;} setProjects({kind:'error',message:describeLiveError(error)});});
    return () => own.abort();
  }, [authorized,client,router,session,snapshot.authenticated,workspace,projectRefresh,snapshot.identity]);
  useEffect(() => {
    const profile = requestedProfile;
    if (!profile || reviewHandoff || overviewRoute || !projectKnown || !workspace || !project) return;
    const own = new AbortController();
    const signal = AbortSignal.any([session.controller().signal, own.signal]);
    void readAllPages(client,session,`/v1/workspaces/${encodeURIComponent(workspace)}/projects/${encodeURIComponent(project)}/icp-versions`,toIcpVersions,signal)
      .then(items => {if (!own.signal.aborted && !items.some(item=>item.id===profile)) setSelectionError('Profile not found (404)');})
      .catch(error => {if (!own.signal.aborted && !(error instanceof LiveCancelled)) setSelectionError('Could not verify profile');});
    return () => own.abort();
  }, [client,session,workspace,project,projectKnown,requestedProfile,reviewHandoff,overviewRoute]);
  function mayLeaveOffer(){return !document.querySelector('[data-live-unsaved="true"]:not([data-baseline-revision])') || window.confirm(t('Discard unsaved changes?'));}
  function switchScope(nextWorkspace:string|null,nextProject:string|null){
    let destination:string|null=null;
    if(documentsForPath(pathname)&&pathname!=='/app/documents')destination='/app/documents';
    if(/^\/app\/discussions\/(s\/|local-|new\/prospect\/)/.test(pathname))destination='/app';
    if(/^\/app\/discover\/(?!new$|edit$)[^/]+$/.test(pathname))destination='/app/runs';
    const params=new URLSearchParams();
    if(nextWorkspace)params.set('workspace',nextWorkspace);
    if(nextProject)params.set('project',nextProject);
    const target=destination ? `${destination}?${params}` : null;
    if(target)beginNavigation(target);
    session.next({workspace:nextWorkspace,project:nextProject});
    updateUrl(router,{workspace:nextWorkspace,project:nextProject,...clearedProjectRecords});
    if(target)router.replace(target);
  }
  function chooseWorkspace(id:string) {
    if (workspaces.kind !== 'ready' || !workspaces.items.some(item => item.id === id)) return;
    void session.transition(async()=>{if(!mayLeaveOffer())return;allowAutoSelection.current=true;setAccessError('');setSelectionError('');setProjects({kind:'loading'});switchScope(id,null);}).catch(()=>{});
  }
  function chooseProject(id:string) {
    if (projects.kind !== 'ready' || !projects.items.some(item => item.id === id)) return;
    void session.transition(async()=>{if(!mayLeaveOffer())return;setSelectionError('');switchScope(workspace,id);}).catch(()=>{});
  }
  function saved(info:{projectId:string;icpVersionId:string}) {
    updateUrl(router,{workspace,project:info.projectId,profile:info.icpVersionId});
    session.next({project:info.projectId});
    setProjects({kind:'loading'});
    setProjectRefresh(value=>value+1);
    const params=new URLSearchParams({workspace:workspace!,project:info.projectId,profile:info.icpVersionId});
    if(conversationEnabled)params.set('review','1');
    const target=`${conversationEnabled?'/app/overview':'/app'}?${params}`;
    beginNavigation(target);router.push(target);
  }
  function navigate(path:string) {
    const params = new URLSearchParams(); if (workspace) params.set('workspace',workspace); if (project) params.set('project',project); if (project && requested('profile')) params.set('profile',requested('profile')!);
    const target=new URL(path,window.location.origin);
    if(target.searchParams.get('review')==='1')params.delete('profile');
    applyConversationNavigationScope(target,params,conversationHome);
    void session.transition(async()=>{if(mayLeaveOffer()){
      if(navigateLocalDiscussion(pathname,target,conversationHome,window.history))return;
      beginNavigation(target.pathname+target.search);router.push(target.pathname+target.search+target.hash);
    }}).catch(()=>{});
  }
  const signInFrame=(body:React.ReactNode)=><main ref={signInMain} tabIndex={-1} className="main-shell live-workspace live-signin">
    <header className="live-signin-top">{languagePicker}</header>
    <section className="panel live-signin-card"><LiveBrand/>{body}</section>
    <p className="live-signin-note"><ShieldCheck size={14} aria-hidden="true"/>{t('Private workspace. Sign-in is required for every visitor.')}</p>
  </main>;
  if (!auth || authBootstrap.kind==='initializing') return signInFrame(<div role={authBootstrap.kind==='configuration_error'?'alert':'status'}><h1>{t(authBootstrap.kind==='initializing'?'Initializing sign-in…':'Live sign-in unavailable')}</h1>{authBootstrap.kind==='configuration_error'&&authError&&<p>{t(authError)}</p>}</div>);
  if (!snapshot.authenticated) return signInFrame(<><h1>{t('Sign in')}</h1><p>{t('Sign in to access your workspaces.')}</p><p>{t('Use the work email on your invitation. The next page asks for that email and its password.')}</p><p className="live-auth-hint">{t('Google is on the next page, and only for accounts created with Google.')}</p>
    {draftRecovery.hasRetained()&&<p role="alert">{t('Your session ended. Your unsaved draft is retained in this tab. Sign in again to recover it and compare the current revision.')}</p>}
    {session.preparationEditsWereCleared()&&<p role="alert">{t('Your session ended. Preparation edits on this page were cleared. A submitted save may have completed. Sign in and read the original operation before retrying.')}</p>}{authError&&<p className="live-auth-alert" role="alert">{t(authError)}</p>}<button className="live-primary" onClick={() => void auth.signIn(pathname + window.location.search)}>{t('Sign in')}</button></>);
  if(opening&&opening.id===navigationSnapshot()?.id&&pathname!==opening.path)return <main className="main-shell live-workspace" aria-busy="true">
    <section className="panel" role="status"><h1>{t('Opening page…')}</h1>
      <p>{t('Your previous edits were saved or explicitly discarded before navigation.')}</p>
      {/* Native recovery cannot re-open the editable old route while an RSC request remains pending. */}
      <a href={opening.href}>{t('Reload the requested page')}</a>
    </section>
  </main>;
  const workspaceName=workspaces.kind==='ready'?workspaces.items.find(item=>item.id===workspace)?.name:undefined;
  const projectName=projects.kind==='ready'?projects.items.find(item=>item.id===project)?.name:undefined;
  const accountEmail=auth.accountEmail?.()??null;
  const accessDetails=<>
    {accountEmail && <p className="live-account-email">{t('Signed in as')}: <b>{accountEmail}</b></p>}
    {authorized && <p>{t('Role')}: {roles.map(t).join(', ')}</p>}
    {lastChecked?.identity===snapshot.identity&&<p>{t('Last checked')}: {new Date(lastChecked.time).toLocaleTimeString(locale)}</p>}
  </>;
  const diagnosticPanel=diagnostic?.identity===snapshot.identity?<>
    <p role="status" aria-live="polite">{t(diagnostic.result==='copied'?'Diagnostics copied.':diagnostic.result==='failed'?'Could not copy. Select the diagnostics below.':'Copying diagnostics…')}</p>
    {diagnostic.result==='failed'&&<label>{t('Diagnostic details')}<textarea aria-label={t('Diagnostic details')} readOnly rows={7} value={diagnostic.text}/></label>}
  </>:null;
  // Conversation routes own their heading and context: no page heading, no scope panels.
  const firstProjectEntry=authorized&&!project&&!selectionError&&projects.kind==='ready'&&!projects.items.length&&
    (pathname==='/app'||pathname==='/app/overview'&&!reviewHandoff);
  const hideHeading=firstProjectEntry||conversationHome&&Boolean(discussion);
  const signOut=()=>void session.transition(async()=>{if(!mayLeaveOffer())return;clearScopeCache();session.setToken(undefined);await auth.signOut();}).catch(()=>{});
  // The retained shell keeps its original scope panels, account footer and top-bar
  // controls; only the conversation shell moves them into the compact sidebar.
  const legacyScope=<div className="live-scope-grid"><section className="panel" aria-label={t('Workspace selection')}><h2>{t('Workspaces')}</h2>
    {workspaces.kind==='loading'&&<p role="status">{t('Loading workspaces…')}</p>}
    {workspaces.kind==='error'&&<><p role="alert">{localizeError(workspaces.message)}</p><button disabled={accessChecking} onClick={retryAccess}>{t('Retry loading workspaces')}</button></>}
    {workspaces.kind==='ready'&&(workspaces.items.length?<label className="live-scope-select">{t('Workspace')} <select aria-label={t('Workspace')} value={workspace||''} onChange={event=>chooseWorkspace(event.target.value)}><option value="">{t('Choose workspace')}</option>{workspaces.items.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>:<><p>{t('No workspace membership. Ask an administrator for access.')}</p><p>{t('Check that you used the account invited to this workspace. Use Sign out to change accounts.')}</p></>)}
    {authorized?<details className="live-access-details"><summary>{t('Access details')}</summary>{accessDetails}</details>:accessDetails}
    {workspaces.kind==='ready'&&<button disabled={accessChecking} onClick={retryAccess}>{t('Check access again')}</button>}
    {workspaces.kind==='ready'&&accessError&&<p role="alert">{localizeError(accessError)}</p>}
    {accessChecking&&<p role="status" aria-live="polite">{t('Checking access…')}</p>}
    {(workspaces.kind==='error'||workspaces.kind==='ready'&&!workspaces.items.length)&&<><p>{t('Contact your workspace administrator.')}</p><button onClick={()=>void copyDiagnostics()}>{t('Copy diagnostics')}</button></>}
    {diagnosticPanel}
  </section>
  {authorized&&!firstProjectEntry&&<section className="panel" aria-label={t('Project selection')}><h2>{t('Projects')}</h2>
    {projects.kind==='loading'&&<p role="status">{t('Loading projects…')}</p>}
    {projects.kind==='error'&&<><p role="alert">{localizeError(projects.message)}</p><button onClick={()=>{setProjects({kind:'loading'});setProjectRefresh(value=>value+1);}}>{t('Retry loading projects')}</button></>}
    {projects.kind==='ready'&&(projects.items.length?<ProjectFields {...{t,projects,project}} onProject={chooseProject} className="live-scope-select"/>:<p>{t('No projects yet.')}</p>)}
    {(canCreate||canEdit&&projectKnown&&projectActive)&&<div className="inline">{canCreate&&<button onClick={()=>navigate('/app/discover/new')}>{t('New project')}</button>}{canEdit&&projectKnown&&projectActive&&<button onClick={()=>navigate('/app/discover/edit')}>{t('Edit offer')}</button>}</div>}
  </section>}
  </div>;
  const legacyFooter=<div className="user-profile"><div className="avatar" aria-hidden="true">{(workspaceName||'F').slice(0,1).toUpperCase()}</div><span><b>{workspaceName||t('No workspace selected')}</b><small>{projectName||t('No project selected')}</small></span></div>;
  // First-run only: without membership the focused access card is the page, not a sidebar.
  const noAccess=!authorized?<div className="live-scope-grid live-scope-empty"><section className="panel" aria-label={t('Workspace selection')}><h2>{t('Workspaces')}</h2>
    {workspaces.kind==='loading'&&<p role="status">{t('Loading workspaces…')}</p>}
    {workspaces.kind==='error'&&<><p role="alert">{localizeError(workspaces.message)}</p><button disabled={accessChecking} onClick={retryAccess}>{t('Retry loading workspaces')}</button></>}
    {workspaces.kind==='ready'&&(workspaces.items.length?<label className="live-scope-select">{t('Workspace')} <select aria-label={t('Workspace')} value={workspace||''} onChange={event=>chooseWorkspace(event.target.value)}><option value="">{t('Choose workspace')}</option>{workspaces.items.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>:<><p>{t('No workspace membership. Ask an administrator for access.')}</p><p>{t('Check that you used the account invited to this workspace. Use Sign out to change accounts.')}</p></>)}
    {accessDetails}
    {accessChecking&&<p role="status" aria-live="polite">{t('Checking access…')}</p>}
    {accessError&&<p role="alert">{localizeError(accessError)}</p>}
    {(workspaces.kind==='error'||workspaces.kind==='ready'&&!workspaces.items.length)&&<><p>{t('Contact your workspace administrator.')}</p><button onClick={()=>void copyDiagnostics()}>{t('Copy diagnostics')}</button></>}
  </section></div>:null;
  return <LiveFrame t={t} pathname={pathname} conversationHome={conversationHome} hideHeading={hideHeading}
    scope={conversationHome&&authorized?<ScopeSwitcher t={t} workspace={workspace} project={project} workspaces={workspaces} projects={projects} authorized={authorized} canCreate={canCreate} accessChecking={accessChecking} accessError={accessError} notice={selectionError} onWorkspace={chooseWorkspace} onProject={chooseProject} onNewProject={()=>navigate('/app/discover/new')} onCheckAccess={retryAccess}/>:null}
    navigation={<LiveNavigation t={t} navigate={navigate} pathname={pathname} conversationHome={conversationHome} authorized={authorized} projectKnown={projectKnown} canEdit={canEdit} projectActive={projectActive} canCreate={canCreate}/>}
    footer={conversationHome?<AccountMenu t={t} email={accountEmail} workspaceName={workspaceName??null} roles={roles} authorized={authorized} locale={locale} onLocale={value=>void updateLocale(value)} localeSaving={localeSaving} localeDisabled={!interactionReady} accessDetails={accessDetails} accessChecking={accessChecking} accessError={accessError} diagnostic={diagnosticPanel} onRetryAccess={retryAccess} onSignOut={signOut}/>:legacyFooter}
    header={<LiveTopbar t={t} pathname={pathname} projectName={projectName??null} conversationHome={conversationHome} hidePageTitle={hideHeading}
       search={shell==='conversation'&&authorized&&projectKnown&&workspace&&project?<ProjectSearch key={snapshot.identity}
         {...{client,session,workspace,project,locale,t,navigate}} projectName={projectName??t('This project')}/>:undefined}
       languagePicker={conversationHome?undefined:languagePicker} signOut={conversationHome?undefined:<button onClick={signOut}>{t('Sign out')}</button>}/>}>
    {firstProjectEntry&&<section className="panel" aria-labelledby="first-project-heading">
       <h1 id="first-project-heading">{t(canCreate?'Create your first project':'No projects available')}</h1>
       <p>{t(canCreate?'Define your offer and the buyers you want to reach.':'Ask a workspace administrator for access to a project.')}</p>
       {canCreate&&<button type="button" className="live-primary" onClick={()=>navigate('/app/discover/new')}>{t('New project')}</button>}
     </section>}
     {conversationHome?noAccess:legacyScope}
    {!conversationHome&&selectionError&&<section className="panel" role="alert">{t(selectionError)}</section>}
    {authorized && projectKnown && capabilityBlocked && shell==='checking' && <section className="panel" role="status" aria-live="polite"><p>{salesCapabilityText(locale,'checking')}</p></section>}
    {authorized && capabilityBlocked && shell==='unavailable' && <section className="panel" role="alert"><h2>{salesCapabilityText(locale,'unavailable')}</h2><p>{t(capability.reason)}</p><button disabled={capability.refreshing} onClick={()=>capability.retry()}>{salesCapabilityText(locale,'retry')}</button></section>}
    {localeError && <section className="panel" role="alert">{localizeError(localeError)}</section>}
    {authorized && projectKnown && discussion && <LiveConversation search={searchParams.toString()} enabled={conversationHome} salesAdmissionEnabled={shell==='conversation'} session={session} client={client} pathname={pathname} locale={locale} t={t} navigate={navigate} canViewOffer={canEdit&&projectActive} canViewResults={true}/>}
     {authorized&&projectKnown&&documentsForPath(pathname)&&
       <OfferDocumentDetailRoute {...{locale,t}} enabled={conversationHome&&pathname==='/app/documents'} canEdit={canEdit&&projectActive}>
         <SalesDocuments admissionEnabled={conversationHome} key={snapshot.identity+pathname} {...{session,client,t,navigate,pathname,locale}}/>
       </OfferDocumentDetailRoute>}
    {authorized&&projectKnown&&reviewHandoff&&<LiveProfilePanel key={`${snapshot.identity}:review:${requestedProfile??''}`}
       handoff profileId={requestedProfile} canApprove={canApprove&&projectActive} canHandOff={canEdit&&projectActive} t={t} onNavigate={navigate}/>}
     {authorized && projectKnown && overviewRoute && !reviewHandoff && <OverviewReports key={`overview-${snapshot.identity}`} locale={locale}
      marketing={pathname==='/app/overview'&&projects.kind==='ready'&&projects.items.some(row=>row.id===project&&row.emailCampaigns===true)}
      sales={pathname==='/app/overview'&&projects.kind==='ready'&&projects.items.some(row=>row.id===project&&row.orderFinance===true)}
      requested={searchParams.get('view')} start={searchParams.get('report_start')} end={searchParams.get('report_end')}>
      {shell==='conversation'?<OverviewReviewQueue locale={locale} canEdit={canBuyerEdit&&projectActive} canQuote={canEdit&&projectActive}
        canReview={canApprove&&projectActive} ownMembershipId={workspaces.kind==='ready'?workspaces.items.find(item=>item.id===workspace)?.membershipId??null:null}
        t={t} onNavigate={navigate}/>:<LiveWorkQueue key={`queue-${workspace}-${project}`} t={t} onNavigate={navigate}/>}
      <PilotBudgetPanel key={`pilot-summary-${snapshot.identity}`} locale={locale} isAdmin={canArchive} summary/>
      <LeadProgressPanel key={`lead-overview-${snapshot.identity}`} mode="overview" locale={locale} onNavigate={navigate}/>
      <LiveProfilePanel key={`${workspace}-${project}`} canApprove={canApprove&&projectActive} t={t}/>
      <LiveUsage key={`usage-${snapshot.identity}`} t={t}/>
      {canArchive && <details className="live-project-management" key={`management-${workspace}-${project}`}>
        <summary>{t('Project management')}</summary>
        <LiveProjectManager key={`manager-${workspace}-${project}`} projectId={project!} t={t} onArchived={()=>{session.next({project:null});updateUrl(router,{project:null,profile:null});setProjects({kind:'loading'});setProjectRefresh(value=>value+1);}}/>
      </details>}
    </OverviewReports>}
    {authorized&&projectKnown&&pathname==='/app/operations'&&<LeadProgressPanel key={`lead-queue-${snapshot.identity}`} mode="queue" canAssign={canCreate} ownMembershipId={workspaces.kind==='ready'?workspaces.items.find(item=>item.id===workspace)?.membershipId??null:null} locale={locale} canEdit={canBuyerEdit&&projectActive} onNavigate={navigate}/>}
    {authorized&&projectKnown&&pathname==='/app/operations'&&projects.kind==='ready'&&projects.items.find(item=>item.id===project)?.emailCampaigns&&
      <div id="campaign-follow-ups"><CampaignReplies key={snapshot.identity} locale={locale} selected={null} queue canAssign={false} canAccept={canEdit&&projectActive}/></div>}
    {authorized&&projectKnown&&pathname==='/app/operations'&&projects.kind==='ready'&&projects.items.find(item=>item.id===project)?.orderFinance&&
      <OrderFinance key={`${snapshot.identity}:${searchParams.get('finance_revision')}:${searchParams.get('finance_record')}:${searchParams.get('finance_start')}:${searchParams.get('finance_end')}`}
        locale={locale} revision={searchParams.get('finance_revision')} record={searchParams.get('finance_record')}
        start={searchParams.get('finance_start')} end={searchParams.get('finance_end')}/>}
    {authorized&&projectKnown&&pathname==='/app/settings'&&<PilotBudgetPanel key={`pilot-budget-${snapshot.identity}`} locale={locale} isAdmin={canArchive&&projectActive}/>}
    {authorized && canCreate && pathname === '/app/discover/new' && <LiveOfferWizard key={`new-${workspace}`} mode="create" onSaved={saved} t={t}/>}
    {authorized && canEdit && projectKnown && projectActive && pathname === '/app/discover/edit' && <LiveOfferWizard key={`edit-${workspace}-${project}`} mode="edit" projectId={project!} onSaved={saved} t={t} focusDocument={conversationHome?requested('document')??undefined:undefined}/>}
    {authorized && projectKnown && pathname === '/app/market-plans' && <LiveMarketPlans
       key={`${snapshot.identity}:${searchParams.get('plan')??''}:${searchParams.get('handoff')??''}`} planId={searchParams.get('plan')}
       handoffId={searchParams.get('handoff')} canEdit={canEdit&&projectActive} ownMembershipId={workspaces.kind==='ready'?workspaces.items.find(item=>item.id===workspace)?.membershipId??null:null}
       locale={locale} t={t} onNavigate={navigate}/>}
     {authorized && projectKnown && pathname === '/app/accounts' && <LiveCommercial
       key={`${snapshot.identity}:${searchParams.get('buyer')??''}:${searchParams.get('account')??''}:${searchParams.get('opportunity')??''}`}
       buyerId={searchParams.get('buyer')} accountId={searchParams.get('account')} opportunityId={searchParams.get('opportunity')} locale={locale} canLink={canApprove&&projectActive}
        crmMatching={projects.kind==='ready'&&projects.items.find(item=>item.id===project)?.crmMatching===true}
       canEdit={canEdit&&projectActive} ownMembershipId={workspaces.kind==='ready'?workspaces.items.find(item=>item.id===workspace)?.membershipId??null:null}
       onNavigate={navigate} t={t}/>}
     {authorized && projectKnown && pathname === '/app/results' && <LiveResults contextualStudio={shell==='conversation'} key={`results-${snapshot.identity}`} locale={locale} canReview={canApprove} canEdit={canEdit} canQuote={canEdit} canAssign={canCreate} canImport={canCreate} ownMembershipId={workspaces.kind==='ready'?workspaces.items.find(item=>item.id===workspace)?.membershipId??null:null} t={t}/>}
    {authorized && projectKnown && pathname === '/app/discover' && <LiveBuyers key={`${snapshot.identity}:${searchParams.get('run_id')??''}`} contextualStudio={shell==='conversation'} locale={locale} canReview={canApprove} canEdit={canBuyerEdit} canQuote={canEdit} canAssign={canCreate} canImport={canCreate} ownMembershipId={workspaces.kind==='ready'?workspaces.items.find(item=>item.id===workspace)?.membershipId:null}/>}
    {authorized && projectKnown && (pathname === '/app/runs' || /^\/app\/discover\/[^/]+$/.test(pathname) && !['new','edit'].includes(pathname.split('/')[3])) && <LiveRunProgress locale={locale} key={`runs-${workspace}-${project}-${pathname}`} runId={pathname.startsWith('/app/discover/')?pathname.split('/')[3]:undefined} canStart={canEdit&&projectActive} canReview={canApprove&&projectActive}
       setupProfile={setupProfile} onReviewProfile={id=>navigate(`/app/overview?${new URLSearchParams({profile:id,review:'1'})}`)} t={t} onOpenBuyers={id=>navigate(`/app/discover?${new URLSearchParams({run_id:id})}`)}/>}
    {authorized && projectKnown && pathname === '/app/outreach' && (()=>{
       const approval=readDraftApproval(searchParams.get('approval'));
       const campaignsEnabled=projects.kind==='ready'&&projects.items.find(item=>item.id===project)?.emailCampaigns===true;
        const sourcePreparation=searchParams.get('source_preparation'),sourceRevision=searchParams.get('source_revision');
        const preparations=<LeadPreparationsPanel canStartCampaign={campaignsEnabled&&canBuyerEdit&&projectActive} reviewQueue={shell==='conversation'} key={`preparations-${workspace}-${project}`} locale={locale} canEdit={canEdit&&projectActive} canReview={canApprove&&projectActive}/>;
       const drafts=<LiveDraftEditor key={`drafts-${workspace}-${project}`} locale={locale} canGenerate={canEdit&&projectActive}
         canReviewSender={canApprove&&projectActive} canRequestReview={canBuyerEdit&&projectActive} canApprove={canApprove&&projectActive} canExport={canBuyerEdit&&projectActive}/>;
       const campaigns=campaignsEnabled
         ?<div key={`campaign-tools-${snapshot.identity}`}><CampaignReplies key={`replies-${snapshot.identity}-${searchParams.get('reply')}`} locale={locale} queue={false} selected={searchParams.get('reply')}
              canAssign={canBuyerEdit&&projectActive} canAccept={canEdit&&projectActive}/>
            <EmailCampaigns key={`campaigns-${snapshot.identity}-${searchParams.get('campaign')}-${searchParams.get('campaign_revision')}-${searchParams.get('message')}-${JSON.stringify([sourcePreparation,sourceRevision])}`} locale={locale}
               sourcePreparation={sourcePreparation} sourceRevision={sourceRevision}
              initialCampaign={searchParams.get('campaign')} initialRevision={Number(searchParams.get('campaign_revision'))} originalMessage={searchParams.get('message')}
              canEdit={canBuyerEdit&&projectActive} canReview={canApprove&&projectActive}/></div>:null;
       return approval?[drafts,preparations,campaigns]:[campaigns,preparations,drafts];
     })()}
    {authorized && pathname === '/app/settings' && <><LiveSettings key={`settings-${workspace}`} workspace={workspace!} locale={locale} isAdmin={canArchive} roles={roles} canViewBudget={roles.some(role=>['operator','reviewer','workspace_admin'].includes(role))} onLocale={setLocale} onVersion={setPrefVersion} currentVersion={prefVersion} t={t}/><LivePolicySettings key={`policy-${workspace}`} roles={roles} t={t}/>
       {canArchive&&<BusinessUnitPlanning key={`unit-planning-${snapshot.identity}`} projectName={projectName} projectActive={projectActive}
          unitAccess={projects.kind==='ready'&&projects.items.some(item=>item.businessUnit!==undefined)} onAssignment={()=>setProjectRefresh(value=>value+1)} t={t}/>}</>}
    {authorized && pathname === '/app/operations' && <LiveOperations key={`operations-${workspace}-${project}`} workspace={workspace!} project={projectKnown?project:null} isAdmin={canArchive} onOpenBuyers={()=>navigate('/app/discover')} onOpenOverview={conversationHome?()=>navigate('/app/overview'):undefined} t={t}/>}
    {authorized && !capabilityBlocked && !documentsForPath(pathname) && !discussion && !overviewRoute && !reviewHandoff && !['/app','/app/discover','/app/discover/new','/app/discover/edit','/app/results','/app/runs','/app/outreach','/app/settings','/app/operations','/app/accounts','/app/market-plans'].includes(pathname) && !/^\/app\/discover\/[^/]+$/.test(pathname) && <LiveUnavailable state="unavailable"/>}
  </LiveFrame>;
}
