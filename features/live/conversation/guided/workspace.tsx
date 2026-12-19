'use client'

import { Activity, ArrowRight, ArrowUp, BarChart3, Bell, BookOpen, Brain, CalendarDays, CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Columns2, ListChecks,
  EyeOff, FileSearch, FileText, Globe2, Leaf, Mail, Menu, MessageCircle, MessageSquare, LogOut,
  Origami, FolderOpen, Paperclip, ScanSearch, Search, Settings2, Sparkles, SquarePen, Users, Wheat, Building2 } from 'lucide-react'
import { useStudio, type Studio, type StudioProps } from './use-studio'
import { channelLabel } from './playbook-pack'
import { citationLabel } from './history'
import { Answer, DraftActions } from './answer'
import { OpenActions } from './relationship-card'
import { BriefcaseBusiness } from 'lucide-react'
import { MobileMenu, InlineWork } from './panel'
import './workspace.css'
import './thread.css'
import { AssistantMode } from './assistant-cards'
import { PilotStatus, PilotThreadCueBar, ResumeTask } from './pilot-view'
import { cleanStarterPrompts, DemoBanner, OnboardingCard } from './onboarding'
import { DailyBrief } from './daily-brief'
import { ChangeSummary, ModeLabel, PilotPathCard } from './pilot-dashboard'
import { isLocalSalesPlan } from './sales-recommendation'
import { currentBuyerBrief } from './buyer-brief'
import { isLocalPostCallPlan } from './post-call'
import { isLocalProposalBriefPlan } from './proposal-brief'

export function Rail({s,user}:{s:Studio;user:string}){
  const {t,room,thread,home,setPanel}=s
  const management=<>
      {s.pilot&&s.canWrite&&!s.isTemp&&room.enabled&&<button onClick={()=>s.openOpportunities(s.active?.name)}>
        <BriefcaseBusiness/>{t('商機','Opportunities')}<small>{room.opportunities?.length||''}</small></button>}
      {!s.isTemp&&<button aria-label={t('搜尋工作區','Search workspace')} onClick={()=>setPanel('search')}>
        <Search/>{t('搜尋','Search')}</button>}
      {!s.isTemp&&<button onClick={()=>setPanel('drafts')}><FileText/>{t('已儲存','Saved work')}<small>{room.drafts.length+room.saved.length||''}</small></button>}
      {s.tenantClean&&!s.demoActive&&!s.isTemp&&<button aria-label={t('品牌起步','Brand setup')} onClick={()=>setPanel('onboarding')}>
        <Sparkles/>{t('品牌起步','Brand setup')}</button>}
      {s.pilot&&!s.isTemp&&<button onClick={()=>setPanel('pilot')}><Activity/>{t('試用總覽','Pilot overview')}</button>}
      {s.pilot&&!s.isTemp&&<button onClick={()=>setPanel('pilotSession')}><ListChecks/>{t('試用任務','Pilot session')}</button>}
      {s.pilot&&<button onClick={()=>setPanel('insights')}><BarChart3/>{t('品牌健康','Brand health')}</button>}
      {s.pilot&&s.workspaceId&&<button onClick={()=>setPanel('reviews')}><Bell/>{t('工作收件匣','Action inbox')}<small>{s.unreadNotifications||''}</small></button>}
      {s.pilot&&<button onClick={()=>setPanel('team')}><Building2/>{t('團隊與工作區','Team & workspace')}<small>{s.members?.length||''}</small></button>}
  </>
  return <nav className="g-rail" aria-label={t('工作區','Workspace')}>
    <div className="g-logo"><Origami size={28} strokeWidth={2.3}/>BuyerOS</div>
    {s.pilot&&<button className="g-workspace" onClick={()=>setPanel('team')}>
      <Building2 size={16}/><span><b>{s.workspaceName??t('個人工作區','Personal workspace')}</b>
      <small>{s.workspaceRole??'owner'}</small></span><ChevronRight size={14}/>
    </button>}
    <button className="g-new" onClick={s.newChat}><SquarePen/>{t('新對話','New chat')}</button>
    <div className="g-nav">
      {s.pilot&&s.canWrite&&!s.isTemp&&room.enabled&&<button data-rail-daily="today" aria-label={t('今日','Today')} onClick={()=>setPanel('today')}>
        <CalendarDays/>{t('今日','Today')}<small>{s.cockpit.counts.due||''}</small></button>}
      <button data-rail-daily="buyers" onClick={()=>setPanel('buyers')}><Users/>{t('買家名單','Buyers')}<small>{s.all.length}</small></button>
      <button data-rail-daily="brand" onClick={()=>setPanel('profile')}><Settings2/>{t('我的品牌','My brand')}</button>
      {!s.simple&&management}
    </div>
    {s.simple&&<details className="g-more-nav" data-rail-more>
      <summary><ChevronDown size={17} aria-hidden/>{t('更多','More')}<small>{t('管理及工具','Manage & tools')}</small></summary>
      <div className="g-nav">{management}</div>
    </details>}
    <div className="g-recents">
      <h3>{t('最近對話','Recent chats')}</h3>
      {room.threads.map(item=><button key={item.id} aria-current={!home&&item.id===thread.id?'page':undefined}
        onClick={()=>s.openThread(item.id)}>
        {item.source?<BookOpen/>:item.stage==='draft'?<Mail/>:<MessageSquare/>}
        <span><strong>{item.title}</strong><small>{item.plan?.assistant?.opportunity?t('商機','Opportunities'):stageLabel(s,item.stage,item)}</small></span>
      </button>)}
      {!room.threads.length&&<p className="g-muted">{s.isTemp?t('無痕對話','Temporary chat'):t('未有對話','No conversations yet')}</p>}
    </div>
    <div className="g-user"><span>{user.split(' ').map(w=>w[0]).join('').slice(0,2)}</span>
      <div><b>{user}</b><small>{s.pilot?s.canWrite?t('銷售人員','Operator'):t('檢視者','Viewer'):t('本機預覽','Local preview')}</small></div>
      {s.pilot?<button className="g-icon" aria-label={t('登出','Sign out')} title={t('登出','Sign out')} onClick={s.pilot.signOut}><LogOut/></button>:
        <button className="g-icon" aria-label={t('關於預覽','About this preview')} onClick={()=>setPanel('about')}><CircleHelp/></button>}
    </div>
  </nav>
}

function stageLabel(s:Studio,stage:Studio['thread']['stage'],thread?:Studio['thread']){
  const {t}=s
  if(isLocalPostCallPlan(thread?.plan))return t('會後整理','Debrief')
  if(isLocalProposalBriefPlan(thread?.plan))return t('提案摘要','Proposal brief')
  const brief=currentBuyerBrief(thread)
  if(brief?.buyerBrief?.mode==='next')return t('下一步','Next step')
  if(brief?.buyerBrief?.mode==='prep')return t('通話準備','Call prep')
  if(brief?.buyerBrief?.mode==='ready')return t('就緒檢查','Readiness')
  if(brief?.buyerBrief?.mode==='nudge')return t('跟進建議','Follow-up wording')
  if(brief)return t('買家簡報','Buyer brief')
  if(isLocalSalesPlan(thread?.plan))return t('本機建議','Local advice')
  switch(stage){
    case 'choose':return t('選擇渠道','Choose a channel')
    case 'shortlist':return t('選擇買家','Choose a buyer')
    case 'document':return t('文件問答','Document Q&A')
    case 'draft':return t('檢視草稿','Review draft')
    case 'meeting':return t('會議準備','Meeting prep')
    case 'report':return t('進度摘要','Progress summary')
    default:return t('繼續對話','Continue chat')
  }
}

function Header({s}:{s:Studio}){
  const {t,setPanel,brand}=s
  return <header className="g-top">
    <button className="g-icon g-mobile" aria-label={t('開啟選單','Open menu')} onClick={()=>setPanel('menu')}><Menu/></button>
    <button className="g-brand" aria-label={t('切換品牌','Switch brand')} onClick={()=>setPanel('brands')}>
      <i className={s.source?'':'tea'}>{s.source?<Wheat/>:<Leaf/>}</i><b>{brand.name}</b><ChevronDown size={15}/>
    </button>
    <span className="g-path">/</span><button className="g-project" onClick={()=>setPanel('profile')}>{brand.project}</button>
    <div className="g-tools">
      {s.pilot&&<PilotStatus s={s}/>}
      {!s.isTemp&&<button className="g-icon" aria-label={t('搜尋工作區','Search workspace')} title={t('搜尋工作區','Search workspace')}
        onClick={()=>setPanel('search')}><Search/></button>}
      <button className="g-preview" onClick={()=>setPanel('about')}><CircleHelp size={15}/>{t('預覽版','Preview')}</button>
      <button className="g-icon g-lang" aria-label={t('Switch to English','切換至繁體中文')} onClick={s.setLang}>{s.lang==='zh'?'EN':'中'}</button>
      <button className="g-preview" data-view-toggle aria-pressed={!s.simple} title={s.simple?t('切換至進階模式','Switch to detailed mode'):t('切換至簡潔模式','Switch to simple mode')} onClick={()=>s.setSimple(!s.simple)}>{s.simple?t('進階','Detailed'):t('簡潔','Simple')}</button>
      <button className="g-icon" aria-label={t('管理記憶','Manage memory')} onClick={()=>setPanel('memory')}>{s.isTemp||!s.room.enabled?<EyeOff/>:<Brain/>}</button>
      {s.pilot&&s.workspaceId&&<button className="g-icon g-bell" aria-label={t('工作收件匣','Action inbox')} onClick={()=>setPanel('reviews')}>
        <Bell/>{s.unreadNotifications>0&&<span className="g-badge">{s.unreadNotifications>99?'99+':s.unreadNotifications}</span>}
      </button>}
      {s.pilot&&s.workspaceId&&!s.home&&<button className="g-icon" aria-label={t('審閱及留言','Review & comments')} onClick={()=>setPanel('collaboration')}><MessageSquare/></button>}
      <button className="g-icon g-work" aria-label={t('對話工具','Conversation tools')} onClick={()=>s.panel?s.close():setPanel(s.thread.stage==='draft'?'editor':'sources')}><FolderOpen/></button>
      {!s.home&&<button className="g-icon g-mobile" aria-label={t('新對話','New chat')} onClick={s.newChat}><SquarePen/></button>}
    </div>
  </header>
}

function Composer({s}:{s:Studio}){
  const {home,thread,t,composer,isTemp}=s
  const selectedCount=(thread.sourceIds??[]).length
  return <div className="g-composer">
    <PilotThreadCueBar s={s}/>
    <QuickActions s={s}/>
    <textarea rows={home?2:1} ref={composer} aria-label={t('訊息','Message')} maxLength={4000}
      placeholder={home&&s.pilot&&s.canWrite&&!isTemp?t('同邊間買家傾過？貼上會議筆記，或者講低要跟進嘅事…','Who did you meet? Paste notes or describe what to follow up…'):
        home?t('例如：幫我揀三間英國買家，再寫封英文開發信…','Try “Pick three UK buyers and draft an email to the best fit…”'):
        t('繼續問，或者話我知想改啲咩…','Ask a follow-up or tell me what to change…')}
      value={thread.compose} onChange={e=>s.update({...thread,compose:e.target.value})}
      onKeyDown={e=>{
        if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){
          e.preventDefault()
          if(!e.repeat)s.send()
        }
      }}/>
    <div className="g-row">
      <button className={'g-tool'+(thread.source||selectedCount>0?' active':'')} onClick={()=>s.setPanel('sources')}>
        <Paperclip/>{t('資料來源','Sources')}{thread.source?' · 1':selectedCount?' · '+selectedCount:''}
      </button>
      <button className={'g-tool'+(isTemp?' active':'')} onClick={home||isTemp?s.privacy:()=>s.setPanel('memory')}>
        {isTemp?<EyeOff/>:home?<MessageCircle/>:<Brain/>}
        {isTemp?t('無痕對話','Temporary'):home?t('一般對話','Standard'):s.room.enabled?t('記憶開啟','Memory on'):t('記憶關閉','Memory off')}
      </button>
      <AssistantMode s={s}/>
      <button className="g-send" aria-label={t('送出','Send message')} disabled={s.planning||!thread.compose.trim()} onClick={()=>s.send()}><ArrowUp size={21}/></button>
    </div>
    <ModeLabel s={s}/>
    {s.liveEditDraft&&!s.requestError&&<p className="ga-live-note">
      {t('要求翻譯時，MiMo 可能會收到呢封跟進信改過嘅主旨或段落，包括需要重新翻譯嘅內容。只限測試資料。',
         'When you request translation, MiMo may receive the edited subject or paragraphs that need translation again. Use sample data only.')}
    </p>}
    {home&&s.mode==='live'&&!s.requestError&&<p className="ga-live-note">
      {t('使用 Go 額度，唔會額外收費。請只輸入測試資料。','Go allowance only. Use sample information in live chat.')}
    </p>}
    {s.requestError&&<p role="alert" className="g-plan-error">{s.requestError==='privacy'
      ?t('OpenCode Go 未能確認所選模型零資料保留。今次操作已暫停，你嘅對話仍然保留。',
        'OpenCode Go cannot confirm zero data retention for the selected model. This step was blocked. Your chat is intact.')
      :s.mode==='live'
      ?t('未能確認 Go 回覆。訊息已保留，可切換至「AI 模擬」繼續。','No verified Go reply. Your message is still here. Switch to Simulation to continue offline.')
      :t('未能確認最新資料，要求已保留。請檢查同步狀態再試。','Could not verify the latest records. Your request is still here. Check sync and try again.')}</p>}
  </div>
}

function QuickActions({s}:{s:Studio}){
  const {t,home,isTemp,pilot,canWrite,room,thread,active}=s
  if(!pilot||!canWrite||isTemp||!room.enabled||s.planning)return null
  const buyer=active?.name
  const actions=home?[
    {id:'today',label:t('今日焦點','Today’s focus'),text:t('今日應該跟進邊個？','What should I do next today?')},
    {id:'quiet',label:t('沉默商機','Going quiet'),text:t('邊個買家靜咗好耐？','Which opportunities have gone quiet?')},
  ]:buyer?[
    {id:'status',label:t('買家狀態','Buyer status'),text:t(`${buyer} 而家點？`,`Where are we with ${buyer}?`)},
    {id:'next',label:t('下一步','Next step'),text:t(`${buyer} 下一步點問？`,`What should I ask ${buyer}?`)},
    {id:'prep',label:t('通話準備','Call prep'),text:t(`通話準備 ${buyer}`,`Call prep with ${buyer}`)},
  ]:[]
  if(!actions.length)return null
  return <div className="g-quick" data-quick-actions role="group" aria-label={t('快捷動作','Quick actions')}>
    {actions.map(action=><button type="button" key={action.id} data-quick-action={action.id}
      disabled={!!thread.compose.trim()} onClick={()=>void s.send(action.text)}>{action.label}</button>)}
  </div>
}

function Welcome({s,user,photo}:{s:Studio;user:string;photo?:string}){
  const {t,brand,all,room,thread}=s
  const a=all[0]?.name,b=all[1]?.name
  const starts=s.tenantClean&&!s.demoActive?cleanStarterPrompts(s):s.source&&a&&b?[
    {icon:ScanSearch,title:t('搵合適買家','Find buyers'),detail:t('由 '+all.length+' 間揀 3 間，再擬英文信','Pick 3 of '+all.length+' and draft an email'),
      text:t('用現有名單揀 3 間值得跟進嘅英國買家，再幫我寫封英文開發信。','Shortlist 3 UK buyers from our list and draft an introductory email in English.')},
    {icon:Columns2,title:t('比較買家','Compare buyers'),detail:t('比較 '+a+' 同 '+b,'Compare '+a+' and '+b),
      text:t('比較 '+a+' 同 '+b+'，邊間值得先跟進？','Compare '+a+' and '+b+'. Who should we approach first?')},
    {icon:FileSearch,title:t('問文件','Ask a document'),detail:t('試點計劃包括邊幾個渠道？','Which channels are in the pilot?'),
      text:t('根據 TC-01 文件，試點計劃包括邊幾個渠道？','Which channels are in the proposed pilot according to TC-01?')},
    {icon:Mail,title:t('寫開發信','Draft an introduction'),detail:t('向 '+a+' 查詢採購安排','Ask '+a+' about purchasing'),
      text:t('幫我寫封英文開發信畀 '+a+'，問邊位負責採購。','Draft an introductory email to '+a+' asking who handles purchasing.')},
  ]:[
    {icon:Search,title:t('規劃市場研究','Plan research'),detail:t('整理市場同目標客群','Review the market and audience'),text:t('幫我規劃市場研究，搵合適買家。','Help me research potential buyers.')},
    {icon:Mail,title:t('起草開發信','Draft an introduction'),detail:t('由品牌資料出發','Start with your brand'),text:t('用品牌資料寫一封英文開發信。','Draft an English introduction for a buyer.')},
    {icon:MessageSquare,title:t('準備會議','Prepare a meeting'),detail:t('列三個採購問題','Prepare three buyer questions'),text:t('幫我準備第一次採購會議。','Help me prepare a first buyer meeting.')},
    {icon:BookOpen,title:t('了解品牌','Review brand'),detail:t('睇吓有咩資料可用','Review available details'),text:t('我哋嘅品牌資料有啲咩？','What is in our brand profile?')},
  ]
  const recent=room.threads[0]
  const preferences=[...room.memories,...s.personal]
  if(s.pilot&&s.source&&a&&b){
    starts[0]={...starts[0],detail:t('參考 TC-01 揀 3 間，再擬英文信','Use TC-01 to pick 3 and draft an email'),
      text:t('幫我用 TC-01 睇吓英國邊類買家啱，揀三間，再寫封英文開發信。','Use TC-01 to compare UK buyer channels, shortlist 3 buyers and draft an introductory email in English.')}
    if(s.canWrite&&!s.isTemp)starts.unshift({icon:BookOpen,title:t('整理會議筆記','Review meeting notes'),
      detail:t('跟進 '+a+' 嘅樣辦要求','Turn '+a+' notes into a follow-up'),
      text:t('同 '+a+' 開完會，佢哋想睇細包裝同試食，下星期跟進。幫我寫封英文跟進信。',
        'Just met '+a+'. They want smaller packs and a tasting. Follow up next week and draft an English email.')})
    if(s.canWrite&&!s.isTemp)starts.splice(1,0,{icon:Brain,title:t('重溫買家需要','Recall buyer needs'),
      detail:t('睇返 '+a+' 上次講過啲咩','Review the last note for '+a),
      text:t('上次同 '+a+' 傾過啲咩？','What did '+a+' ask for last time?')})
  }
  if(s.pilot&&s.canWrite&&!s.isTemp&&room.enabled&&(s.cockpit.counts.active>0||all.length>0))starts.push({
    icon:ListChecks,title:t('問下一步','Ask what’s next'),
    detail:t('由已儲存嘅回覆同跟進日期排序','Rank saved replies and follow-up dates'),
    text:t('今日最應該跟進邊個？','What should I do next today?'),
  })
  return <div className="g-welcome">
    <div className={'g-hero'+(!s.source?' g-other':'')}>
      {photo&&<div aria-hidden className="g-landscape" style={{backgroundImage:'url("'+photo+'")'}}/>}
      <div><Sparkles size={16}/>{t('你好，','Hello, ')+user.split(' ')[0]}</div>
      <h1>{s.pilot&&s.canWrite&&!s.isTemp?t('今日想跟進邊間買家？','Who needs a follow-up?'):t('今日想搵邊類買家？','Who should we approach?')}</h1>
      <p>{t('講低你嘅目標，我會建議下一步。','Describe your goal and I’ll suggest the next step.')}</p>
    </div>
    <div className="g-start"><Composer s={s}/></div>
    {s.tenantClean&&!s.demoActive&&<OnboardingCard s={s}/>}
    <DailyBrief s={s}/>
    <InlineWork s={s}/>
    <ChangeSummary s={s}/>
    {s.pilot&&s.canWrite&&!s.isTemp&&s.panel!=='buyerReply'&&<button className="g-inform" onClick={()=>s.setPanel('buyerReply')}>
      <Mail size={16}/>{t('分析買家回覆','Analyze buyer reply')}<ChevronRight size={16}/></button>}
    <OpenActions s={s}/>
    {s.isTemp&&<p className="g-inform"><EyeOff/>{t('只用品牌檔案，唔會讀取記憶。離開後，對話同草稿會消失。','Uses the brand profile, skips memory and discards this chat and drafts when you leave.')}</p>}
    {room.enabled&&preferences.length>0&&<button className="g-inform" onClick={()=>s.setPanel('memory')}><Brain/>{brand.name} · {preferences.map(m=>m.text).join(' · ')}<ChevronRight/></button>}
    <div className="g-starts">
      <h2>{t('可以咁開始','Start with a suggestion')}</h2>
      <div className="g-grid">
        {starts.map(({icon:Icon,title,detail,text})=><button key={title} onClick={()=>s.suggest(text,starts.map(item=>item.text))}>
          <i><Icon size={21}/></i><span><b>{title}</b><small>{detail}</small></span><ArrowRight size={17}/>
        </button>)}
      </div>
      {s.pilot&&recent?.stage==='draft'?<ResumeTask s={s} task={recent}/>:recent&&<button className="g-resume" onClick={()=>s.openThread(recent.id)}>
        <MessageSquare size={17}/><span>{t('繼續上次對話','Continue')} · <b>{recent.title}</b></span>
        <small>{stageLabel(s,recent.stage,recent)}</small><ChevronRight size={16}/>
      </button>}
      {thread.brief.channel&&<span className="g-muted">{t('預設渠道','Preferred channel')} · {channelLabel(thread.brief.channel,brand,s.lang)}</span>}
    </div>
  </div>
}

function Conversation({s}:{s:Studio}){
  const {t,thread,tail}=s
  const currentLocalAnswer=currentBuyerBrief(thread)||(isLocalSalesPlan(thread.plan)||isLocalPostCallPlan(thread.plan)||isLocalProposalBriefPlan(thread.plan))&&thread.log.at(-1)?.by==='assistant'?thread.log.length-1:-1
  return <>
    <div className="g-scroll"><div className="g-thread">
      <DailyBrief s={s} compact/>
      <div className="g-running"><Globe2 size={15}/>{s.brand.name} · {thread.brief.market}</div>
      {thread.log.map((line,i)=>i===currentLocalAnswer?null:<div key={i} className={'g-bubble '+line.by}>
        {line.by==='assistant'&&thread.log[i-1]?.by!=='assistant'&&<div className="g-by"><Origami size={18}/>BuyerOS</div>}
        <div className={line.by==='assistant'&&(line.citation||line.citations?.length||line.buyerId)?'g-past':undefined}>
          {line.by==='assistant'&&(line.citation||line.citations?.length||line.buyerId)&&<CheckCircle2 size={16} aria-hidden/>}
          <span>{line.text}</span>
          {line.citations?.map((citation,index)=><button key={citation.docId+citation.chunkId+index} className="g-link" onClick={()=>s.showCitation(citation)}>
            <BookOpen size={15}/> [{index+1}] {citationLabel(citation)}
          </button>)}
          {!line.citations?.length&&line.citation&&s.source&&<button className="g-link" onClick={s.showSourcePassage}><BookOpen size={15}/> [1] {s.source.name}</button>}
          {line.buyerId&&<button className="g-link" onClick={()=>s.showEvidence(line.buyerId!)}><BookOpen size={15}/> {t('睇依據','Evidence')}</button>}
        </div>
      </div>)}
      <div ref={tail} className="g-answer">
        <div className="g-by"><Origami size={22}/>BuyerOS<span role="status" className="g-sr">{stageLabel(s,thread.stage,thread)}</span></div>
        <Answer s={s}/>
        <InlineWork s={s}/>
        {s.panel==='editor'&&thread.stage==='draft'&&<DraftActions s={s}/>}
        {s.panel!=='editor'&&thread.stage!=='draft'&&thread.working&&!currentBuyerBrief(thread)&&!thread.plan?.assistant?.opportunity&&!thread.plan?.assistant?.reply&&(!thread.plan?.assistant?.review||thread.working.buyerId===thread.activeId)&&!['paused','cancelled'].includes(thread.plan?.assistant?.emailState??'')&&<button className="g-tag g-return" onClick={s.resumeDraft}>
          <Mail size={16}/>{t('繼續草稿','Continue draft')} · {s.all.find(b=>b.id===thread.working?.buyerId)?.name}<ChevronRight size={15}/>
        </button>}
      </div>
      <ChangeSummary s={s}/>
      <PilotPathCard s={s}/>
    </div></div>
    <div className="g-foot"><Composer s={s}/>
      <small>{s.isTemp?t('無痕對話 · 離開即清除','Temporary chat · cleared on exit'):
        s.mode==='live'?t('即時 · 只用 Go 額度 · 測試資料 · 不會寄出電郵','Live · Go allowance only · Sample data · No delivery'):
        s.pilot&&s.workspaceId?t('團隊共用 · 離線模式（無模型用量）· 不會寄出買家電郵','Shared with your team · Offline mode (no model usage) · No buyer emails sent'):
        s.pilot?t('私人試用 · 離線模式（無模型用量）· 不會寄出電郵','Private pilot · Offline mode (no model usage) · No delivery'):
        t('本機預覽 · 不會扣款或寄出電郵','Local preview · No charges or email delivery')}</small>
    </div>
  </>
}

export function GuidedWorkspace(props:StudioProps){
  const s=useStudio(props)
  return <div className={'g-studio'+(s.pilot?' g-signed':'')} lang={s.lang==='zh'?'zh-HK':'en'} aria-busy={s.planning}>
    <a className="g-skip" href="#studio-main">{s.t('跳到主要內容','Skip to main content')}</a>
    {s.planning&&<div className="g-planning" role="status">{s.mode==='live'?s.t('MiMo 處理中…','Working with MiMo…'):s.t('核對資料中…','Checking your brief…')}</div>}
    <div className="g-desktop" inert={s.planning}><Rail s={s} user={props.user}/></div>
    <main id="studio-main" className="g-main" tabIndex={-1} inert={s.planning}>
      <Header s={s}/>
      {s.demoActive&&<DemoBanner s={s}/>}
      {s.failed&&<div role="alert" className="g-inform">{s.t('瀏覽器未能儲存。重新載入會失去修改。','Browser storage unavailable. Changes will be lost on reload.')}</div>}
      {s.home?<div className="g-scroll"><Welcome s={s} user={props.user} photo={props.photo}/></div>:<Conversation s={s}/>}
    </main>
    {s.panel==='menu'&&<MobileMenu s={s} user={props.user}/>}
    <Feedback s={s}/>
  </div>
}

export function Feedback({s}:{s:Studio}){
  if(!s.notice&&!s.undo)return null
  return <div className="g-toast" role="status">{s.notice||s.undo?.label}
    {!s.notice&&s.undo&&<button disabled={!s.canUndoChange} onClick={s.undoLast}>{s.t('復原','Undo')}</button>}
  </div>
}
