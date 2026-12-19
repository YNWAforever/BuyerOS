'use client'

import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Bell, Clock3, Mail, Save } from 'lucide-react'
import type { NotificationPreferences, PilotAdapter } from './contracts'
import { diffReviewText, MAX_REVIEW_DIFF_CHARS, type ReviewDiffSegment } from './review-diff'
import './review-tools.css'

type Translate = (zh:string,en:string)=>string
type ApprovedSnapshot = {
  subject:string;body:string;version:number;approvedAt:string;approvedByName:string
}
type CurrentSnapshot = {subject:string;body:string;version:number}

function formatApprovedAt(value:string,zh:boolean){
  const date=new Date(value)
  if(Number.isNaN(date.getTime()))return value
  try{
    return new Intl.DateTimeFormat(zh?'zh-HK':'en-US',{dateStyle:'medium',timeStyle:'short'}).format(date)
  }catch{
    return value
  }
}

function DiffSegments({segments}:{segments:ReviewDiffSegment[]}){
  return <>{segments.map((segment,index)=>{
    if(segment.kind==='equal')return <Fragment key={index}>{segment.text}</Fragment>
    const whitespace=segment.whitespaceOnly?'true':undefined
    if(segment.kind==='delete')return <del key={index} data-whitespace={whitespace}>{segment.text}</del>
    return <ins key={index} data-whitespace={whitespace}>{segment.text}</ins>
  })}</>
}

function DiffField({headingId,label,diff,show,unchangedLabel,emptyLabel}:{
  headingId:string;label:string;diff:{segments:ReviewDiffSegment[]};show:boolean
  unchangedLabel:string;emptyLabel:string
}){
  return <section className="bos-review-field" aria-labelledby={headingId}>
    <div className="bos-review-field-head">
      <h4 id={headingId}>{label}</h4>
      {!show&&<span className="bos-review-unchanged">{unchangedLabel}</span>}
    </div>
    {show&&(diff.segments.length
      ?<div className="bos-review-diff" tabIndex={0} role="group" aria-labelledby={headingId}>
        <DiffSegments segments={diff.segments}/>
      </div>
      :<p className="bos-review-empty">{emptyLabel}</p>)}
  </section>
}

export function ReviewDiff({t,previous,current}:{
  t:Translate
  previous:ApprovedSnapshot|null
  current:CurrentSnapshot
}){
  const zh=t('zh','en')==='zh'
  const id=useId()
  const titleId=id+'-title'
  const subjectId=id+'-subject'
  const bodyId=id+'-body'
  const oldSubject=previous?.subject??''
  const oldBody=previous?.body??''
  const subjectDiff=useMemo(()=>diffReviewText(oldSubject,current.subject),[oldSubject,current.subject])
  const bodyDiff=useMemo(()=>diffReviewText(oldBody,current.body),[oldBody,current.body])
  const noSnapshot=previous===null
  const changed=noSnapshot||subjectDiff.changed||bodyDiff.changed
  const truncated=subjectDiff.truncated||bodyDiff.truncated
  const hasRemoved=[...subjectDiff.segments,...bodyDiff.segments].some(segment=>segment.kind==='delete')
  const hasAdded=[...subjectDiff.segments,...bodyDiff.segments].some(segment=>segment.kind==='insert')
  const showLegend=hasRemoved||hasAdded
  const versionLabel=(version:number)=>version?`v${version}`:t('工作草稿','Working draft')
  const versionRange=previous&&previous.version!==current.version
    ?`${versionLabel(previous.version)} → ${versionLabel(current.version)}`
    :versionLabel(current.version)
  const approver=previous?.approvedByName.trim()??''
  return <section className="bos-review" aria-labelledby={titleId}>
    <header className="bos-review-head">
      <div className="bos-review-title">
        <h3 id={titleId}>{t('自上次批准後嘅修改','Changes since last approval')}</h3>
        <p className="bos-review-meta">
          <span className="bos-review-version">{versionRange}</span>
          {previous&&<>
            <span>{approver
              ?t('由 '+approver+' 批准','Approved by '+approver)
              :t('已批准','Approved')}</span>
            <time dateTime={previous.approvedAt}>{formatApprovedAt(previous.approvedAt,zh)}</time>
          </>}
        </p>
      </div>
      {showLegend&&<div className="bos-review-legend" aria-hidden="true">
        {hasRemoved&&<span><del>{t('已移除','Removed')}</del></span>}
        {hasAdded&&<span><ins>{t('已新增','Added')}</ins></span>}
      </div>}
    </header>
    {showLegend&&<p className="bos-review-sr">
      {t('刪除線標示已移除嘅文字，底線標示新增嘅文字。','Strikethrough shows removals and underlining shows additions.')}
    </p>}
    {noSnapshot&&<p className="bos-review-status" data-tone="new">
      {t('未有已批准版本，以下係現時內容。','No approved snapshot yet. Showing the current version.')}
    </p>}
    {truncated&&<p className="bos-review-note">
      {t('內容過長，只顯示同比較頭 '+MAX_REVIEW_DIFF_CHARS+' 個字元。',
        'Showing changes within the first '+MAX_REVIEW_DIFF_CHARS+' characters.')}
    </p>}
    {!changed&&<p role="status" className="bos-review-status" data-tone="same">
      {truncated
        ?t('頭 '+MAX_REVIEW_DIFF_CHARS+' 個字元未見修改。',
          'No changes in the first '+MAX_REVIEW_DIFF_CHARS+' characters.')
        :t('自上次批准後，主旨同內文冇變更。','The subject and body match the last approval.')}
    </p>}
    {changed&&<>
      <DiffField headingId={subjectId} label={t('主旨','Subject')} diff={subjectDiff}
        show={noSnapshot||subjectDiff.changed} unchangedLabel={t('未變更','Unchanged')}
        emptyLabel={t('（空白）','(Empty)')}/>
      <DiffField headingId={bodyId} label={t('內文','Body')} diff={bodyDiff}
        show={noSnapshot||bodyDiff.changed} unchangedLabel={t('未變更','Unchanged')}
        emptyLabel={t('（空白）','(Empty)')}/>
    </>}
  </section>
}

type BooleanPreferenceKey = 'assignment'|'review'|'comment'|'mention'|'approvalRevoked'|'digest'|'inApp'|'email'
type EventPreferenceKey = Exclude<BooleanPreferenceKey,'inApp'|'email'>
type NotificationDraft = {
  assignment:boolean
  review:boolean
  comment:boolean
  mention:boolean
  approvalRevoked:boolean
  digest:boolean
  inApp:boolean
  email:boolean
  quietOn:boolean
  quietStart:number
  quietEnd:number
  timezone:string
}
type PreferenceError = 'load'|'save'|'invalidTimezone'|'invalid'|'delivery'|'expired'|'forbidden'|'unverified'
type PreferenceErrorSource = 'load'|'save'
type PreferenceStatus = 'load'|'save'|null

const HOURS=Array.from({length:24},(_,hour)=>hour)
const COMMON_TIMEZONES=[
  'UTC','Asia/Hong_Kong','Asia/Singapore','Asia/Tokyo','Asia/Shanghai','Asia/Taipei',
  'Australia/Sydney','Europe/London','Europe/Paris','America/New_York','America/Los_Angeles',
]

function hourText(hour:number){
  return String(hour).padStart(2,'0')+':00'
}

function detectedTimeZone(){
  try{
    return Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Singapore'
  }catch{
    return 'Asia/Singapore'
  }
}

function clampHour(value:number|null|undefined,fallback:number){
  if(typeof value!=='number'||!Number.isFinite(value))return fallback
  return Math.min(23,Math.max(0,Math.round(value)))
}

function draftFromPreferences(preferences:NotificationPreferences):NotificationDraft{
  return {
    assignment:preferences.assignment!==false,
    review:preferences.review!==false,
    comment:preferences.comment!==false,
    mention:preferences.mention!==false,
    approvalRevoked:preferences.approvalRevoked!==false,
    digest:preferences.digest!==false,
    inApp:preferences.inApp!==false,
    email:preferences.email===true,
    quietOn:preferences.quietStart!=null&&preferences.quietEnd!=null&&
      preferences.quietStart!==preferences.quietEnd,
    quietStart:clampHour(preferences.quietStart,22),
    quietEnd:clampHour(preferences.quietEnd,7),
    timezone:(typeof preferences.timezone==='string'?preferences.timezone.trim():'')||detectedTimeZone(),
  }
}

function preferencesFromDraft(draft:NotificationDraft):NotificationPreferences{
  return {
    assignment:draft.assignment,
    review:draft.review,
    comment:draft.comment,
    mention:draft.mention,
    approvalRevoked:draft.approvalRevoked,
    digest:draft.digest,
    inApp:draft.inApp,
    email:draft.email,
    quietStart:draft.quietOn?draft.quietStart:null,
    quietEnd:draft.quietOn?draft.quietEnd:null,
    timezone:draft.timezone.trim(),
  }
}

function validTimeZone(value:string){
  if(!value)return false
  try{
    new Intl.DateTimeFormat('en-US',{timeZone:value})
    return true
  }catch{
    return false
  }
}

function readPreferenceError(error:unknown,source:PreferenceErrorSource):PreferenceError{
  const detail=error instanceof Error?error.message:
    error&&typeof error==='object'&&'message' in error?String((error as {message?:unknown}).message):''
  const status=error&&typeof error==='object'&&'status' in error
    ?(error as {status?:unknown}).status:undefined
  if(detail==='verified_email_required')return 'unverified'
  if(detail==='invalid_timezone')return 'invalidTimezone'
  if(detail==='delivery_required')return 'delivery'
  if(detail==='invalid_quiet_hours'||detail==='invalid_preferences')return 'invalid'
  if(status===401)return 'expired'
  if(status===403)return 'forbidden'
  if(status===422&&source==='save')return 'invalid'
  return source
}

function preferenceErrorText(code:PreferenceError,t:Translate){
  if(code==='unverified')return t('請先驗證電郵地址，或只使用應用內通知。','Verify your email first or keep in-app notifications only.')
  if(code==='load')return t('未能載入通知偏好。','Could not load notification preferences.')
  if(code==='invalidTimezone')return t('時區無效，請用 IANA 名稱，例如 Asia/Hong_Kong。',
    'Invalid timezone. Use an IANA name such as Asia/Hong_Kong.')
  if(code==='invalid')return t('未能儲存，請檢查通知渠道、安靜時段及時區。',
    'Could not save. Check the channels, quiet hours and timezone.')
  if(code==='delivery')return t('至少要開啟一個通知渠道。','Keep at least one notification channel on.')
  if(code==='expired')return t('登入已過期，請重新登入。','Your session expired. Sign in again.')
  if(code==='forbidden')return t('只有工作區成員可以更新通知偏好。',
    'Only workspace members can update notification preferences.')
  return t('未能儲存通知偏好，請再試。','Could not save notification preferences. Try again.')
}

type PreferencesApi = Pick<PilotAdapter['collaboration'],'preferences'|'savePreferences'>

export function NotificationSettings({t,collaboration,mailMode}:{
  t:Translate
  collaboration:PreferencesApi
  mailMode:'capture'|'resend'
}){
  const id=useId()
  const headingId=id+'-title'
  const timezoneListId=id+'-timezones'
  const [draft,setDraft]=useState<NotificationDraft|null>(null)
  const [status,setStatus]=useState<PreferenceStatus>('load')
  const [error,setError]=useState<PreferenceError|null>(null)
  const [notice,setNotice]=useState<'saved'|null>(null)
  const request=useRef(0)

  const loadPreferences=useCallback(async(initial=false)=>{
    const current=++request.current
    if(!initial){
      setStatus('load');setError(null);setNotice(null)
    }
    try{
      const loaded=await collaboration.preferences()
      if(current!==request.current)return
      setDraft(draftFromPreferences(loaded))
      setError(null)
    }catch(caught){
      if(current!==request.current)return
      setError(readPreferenceError(caught,'load'))
    }finally{
      if(current===request.current)setStatus(null)
    }
  },[collaboration])

  useEffect(()=>{
    void loadPreferences(true)
    return ()=>{request.current+=1}
  },[loadPreferences])

  function update(patch:Partial<NotificationDraft>){
    setDraft(current=>current?{...current,...patch}:current)
    setError(null)
    setNotice(null)
  }

  function updateBoolean(key:BooleanPreferenceKey,value:boolean){
    setDraft(current=>{
      if(!current)return current
      const next={...current}
      next[key]=value
      return next
    })
    setError(null)
    setNotice(null)
  }

  const payload=draft?preferencesFromDraft(draft):null
  const timezoneValid=payload?validTimeZone(payload.timezone):false
  const hoursConflict=Boolean(draft&&draft.quietOn&&draft.quietStart===draft.quietEnd)
  const channelsValid=Boolean(draft&&(draft.inApp||draft.email))
  const canSave=Boolean(draft&&timezoneValid&&!hoursConflict&&channelsValid&&status===null)

  async function savePreferences(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!draft||!payload||!canSave)return
    setStatus('save');setError(null);setNotice(null)
    try{
      const saved=await collaboration.savePreferences(payload)
      setDraft(draftFromPreferences(saved))
      setNotice('saved')
    }catch(caught){
      setError(readPreferenceError(caught,'save'))
    }finally{
      setStatus(null)
    }
  }

  const eventOptions:{key:EventPreferenceKey;label:string}[]=[
    {key:'assignment',label:t('工作分派','Assignments')},
    {key:'review',label:t('審閱更新','Review updates')},
    {key:'comment',label:t('新留言','Comments')},
    {key:'mention',label:t('提及我','Mentions')},
    {key:'approvalRevoked',label:t('批准被撤回','Approval revoked')},
    {key:'digest',label:t('每日摘要','Digest')},
  ]

  return <section className="bos-notify" aria-labelledby={headingId} aria-busy={status!==null}>
    <header className="bos-notify-head">
      <h3 id={headingId}><Bell size={17} aria-hidden="true"/>{t('通知偏好','Notification preferences')}</h3>
    </header>
    <div className="bos-notify-mode" data-mode={mailMode}>
      <Mail size={15} aria-hidden="true"/>
      <span>{mailMode==='capture'
        ?t('本機擷取模式：只會喺本機擷取電郵，唔會對外發送。',
          'Email stays in the local test outbox. Nothing is sent.')
        :t('Resend 模式：電郵只會寄到已驗證地址。',
          'Only verified addresses can receive email notifications.')}</span>
    </div>
    {!draft?<>
      {error&&<p role="alert" className="bos-notify-alert">{preferenceErrorText(error,t)}</p>}
      {status==='load'
        ?<p role="status" className="bos-notify-muted">{t('正在載入通知偏好…','Loading notification preferences…')}</p>
        :<button type="button" className="bos-notify-btn" onClick={()=>void loadPreferences()}>
          {t('重試','Retry')}
        </button>}
    </>:<form className="bos-notify-form" onSubmit={savePreferences}>
      {notice==='saved'&&<p role="status" className="bos-notify-ok">
        {t('已儲存通知偏好。','Notification preferences saved.')}
      </p>}
      <fieldset className="bos-notify-group" disabled={status==='save'}>
        <legend>{t('通知類型','Notify me about')}</legend>
        <div className="bos-notify-options">
          {eventOptions.map(option=><label key={option.key} className="bos-notify-check">
            <input type="checkbox" checked={draft[option.key]}
              onChange={event=>updateBoolean(option.key,event.target.checked)}/>
            <span>{option.label}</span>
          </label>)}
        </div>
      </fieldset>
      <fieldset className="bos-notify-group" disabled={status==='save'}>
        <legend>{t('通知渠道','Delivery channels')}</legend>
        <div className="bos-notify-channels">
          <label className="bos-notify-check">
            <input type="checkbox" checked={draft.inApp}
              onChange={event=>updateBoolean('inApp',event.target.checked)}/>
            <span>{t('應用內通知','In-app notifications')}</span>
          </label>
          <label className="bos-notify-check">
            <input type="checkbox" checked={draft.email}
              onChange={event=>updateBoolean('email',event.target.checked)}/>
            <span>
              <b>{t('電郵通知','Email notifications')}</b>
              <small>{t('自願開啟 · 只寄到已驗證電郵地址','Opt-in · verified email addresses only')}</small>
            </span>
          </label>
        </div>
        {!channelsValid&&<p role="alert" className="bos-notify-inline-error">
          {t('至少開啟一個通知渠道。','Keep at least one notification channel on.')}
        </p>}
      </fieldset>
      <fieldset className="bos-notify-group bos-notify-quiet" disabled={status==='save'}>
        <legend><Clock3 size={14} aria-hidden="true"/>{t('電郵安靜時段','Email quiet hours')}</legend>
        <label className="bos-notify-check">
          <input type="checkbox" checked={draft.quietOn}
            onChange={event=>update({quietOn:event.target.checked})}/>
          <span>{t('啟用安靜時段','Enable quiet hours')}</span>
        </label>
        {draft.quietOn&&<div className="bos-notify-hours">
          <label>
            <span>{t('開始','From')}</span>
            <select value={draft.quietStart} onChange={event=>update({quietStart:Number(event.target.value)})}>
              {HOURS.map(hour=><option key={hour} value={hour}>{hourText(hour)}</option>)}
            </select>
          </label>
          <label>
            <span>{t('結束','Until')}</span>
            <select value={draft.quietEnd} onChange={event=>update({quietEnd:Number(event.target.value)})}>
              {HOURS.map(hour=><option key={hour} value={hour}>{hourText(hour)}</option>)}
            </select>
          </label>
        </div>}
        {hoursConflict&&<p role="alert" className="bos-notify-inline-error">
          {t('開始同結束時間要唔同。','Start and end must be different.')}
        </p>}
        <p className="bos-notify-hint">
          {t('只影響電郵通知，應用內通知不受影響。','Quiet hours apply only to email.')}
        </p>
        <label className="bos-notify-timezone">
          <span>{t('時區','Timezone')}</span>
          <input type="text" value={draft.timezone} list={timezoneListId}
            onChange={event=>update({timezone:event.target.value})}
            autoComplete="off" autoCapitalize="none" spellCheck={false}
            placeholder="Asia/Hong_Kong" aria-invalid={!timezoneValid}/>
          <datalist id={timezoneListId}>
            {COMMON_TIMEZONES.map(zone=><option key={zone} value={zone}/>)}
          </datalist>
        </label>
        {!timezoneValid&&<p role="alert" className="bos-notify-inline-error">
          {t('請輸入有效嘅 IANA 時區，例如 Asia/Hong_Kong。',
            'Enter a valid IANA timezone, e.g. Asia/Hong_Kong.')}
        </p>}
      </fieldset>
      {error&&<p role="alert" className="bos-notify-alert">{preferenceErrorText(error,t)}</p>}
      <div className="bos-notify-actions">
        <button type="submit" className="bos-notify-save" disabled={!canSave}>
          <Save size={16} aria-hidden="true"/>
          {status==='save'?t('儲存中…','Saving…'):t('儲存偏好','Save preferences')}
        </button>
      </div>
    </form>}
  </section>
}
