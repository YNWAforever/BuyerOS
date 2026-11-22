'use client';
import {useEffect,useLayoutEffect,useRef,useState,type KeyboardEvent} from 'react';
import {ArrowUp,Building2,Paperclip,Sparkles} from 'lucide-react';
import {UPLOAD_ACCEPT} from '@/services/live/document-upload';
import type {ConversationDrafts} from './draft';
import {draftTextForPrefill,shouldSeedPrefill} from './draft';
import type {SendIntent} from './send-policy';
import type {TurnCapability} from './types';
import {SKILL_MENU_EMPTY,SKILL_MENU_LABEL,SKILL_UNAVAILABLE_REASON,commandInsertion,filterSkillCommands,
  groupSkillCommands,menuKeyIgnoredDuringComposition,resolveSendSkill,skillMenuKey,skillMoreLabel,visibleSkillCommands,type SkillCommand} from './skill-library';

export type ComposerChip={key:string;label:string;prompt:string;skillId:string|null};
export type ComposerAttachment={
  visible:boolean;busy:boolean;percent:number;label:string;
  notice:string;retryable:boolean;onFile:(file:File)=>void;onRetry:()=>void;
};
type Props={
  t:(value:string)=>string;
  locale:'en'|'zh-HK';
  threadKey:string;
  drafts:ConversationDrafts;
  canWrite:boolean;
  sendBlocked?:boolean;
  sending:boolean;
  projectName:string|null;
  companyName:string|null;
  chips:ComposerChip[];
  editChips?:boolean;
  /** A reviewed home-card prompt, applied once on mount; nothing is sent until the person sends. */
  initialText?:string|null;
  initialSkill?:string|null;
  commands:SkillCommand[];
  capability:TurnCapability;
  capabilityNotice:string;
  onRetryCapability:()=>void;
  sendFailed:boolean;
  notice:string;
  attachment:ComposerAttachment|null;
  onSend:(text:string,clientMessageId:string,skillId:string|null,intent:SendIntent)=>Promise<boolean>;
  /** Exact replay of a tab-persisted uncertain attempt; independent of the draft. */
  onRetry?:()=>void;
};
/** Composer owns its unsent text and the exact-once id for an uncertain retry. */
export function ConversationComposer({t,locale,threadKey,drafts,canWrite,sendBlocked=false,sending,projectName,companyName,chips,editChips=false,initialText,initialSkill,commands,capability,capabilityNotice,onRetryCapability,sendFailed,notice,attachment,onSend,onRetry}:Props){
  const [text,setText]=useState(()=>draftTextForPrefill(drafts.read(threadKey),initialText));
  const [pending,setPending]=useState(false);
  const [currentSkill,setCurrentSkill]=useState<string|null>(()=>initialSkill??null);
  const [skillNotice,setSkillNotice]=useState('');
  const [menuDismissed,setMenuDismissed]=useState(false);
  const [activeIndex,setActiveIndex]=useState(0);
  const area=useRef<HTMLTextAreaElement>(null);
  const lastIntent=useRef<SendIntent|null>(null);
  const busy=sending||pending;
  // Notes are an explicit action, never a hidden fallback for a turn attempt.
  const noteMode=capability==='absent';
  useLayoutEffect(()=>{
    const node=area.current;if(!node)return;
    node.style.height='auto';node.style.height=`${Math.min(node.scrollHeight,192)}px`;
  },[text]);
  function change(value:string){
    setText(value);
    if(!editChips||!value.trim()||value.startsWith('/'))setCurrentSkill(null);
    setSkillNotice('');
    setMenuDismissed(false);
    setActiveIndex(0);
    drafts.write(threadKey,value);
  }
  // Locale or catalogue drift can disable the selected skill; never send it silently.
  useEffect(()=>{
    if(!currentSkill)return;
    if(commands.some(command=>command.id===currentSkill&&command.available))return;
    // Clears a stale selection after locale/catalogue drift; the notice is the honest transition.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCurrentSkill(null);setSkillNotice(t(SKILL_UNAVAILABLE_REASON));
  },[commands,currentSkill,t]);
  // A home task card remounts the composer with the reviewed prompt: keep the draft
  // recoverable and move focus there, without overwriting text the person typed.
  useEffect(()=>{
    if(initialText===null||initialText===undefined)return;
    if(shouldSeedPrefill(drafts.read(threadKey)))drafts.write(threadKey,initialText);
    area.current?.focus();
    // Mounted once per reviewed prompt; deliberate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  async function submit(raw:string,skillId:string|null,validateSkill=true,intentOverride?:SendIntent){
    if(busy||!canWrite||sendBlocked||!raw.trim())return;
    // Capture the person's intent from what they clicked, before any pending
    // capability probe can resolve and relabel the surface.
    const intent:SendIntent=intentOverride??(noteMode?'note':'send');
    lastIntent.current=intent;
    // Slash selections are revalidated against current catalogue/locale drift; guided
    // template chips keep their existing registry-gated mapping.
    const resolved=validateSkill?resolveSendSkill(commands,skillId):{skillId,unavailable:false};
    if(resolved.unavailable){setSkillNotice(t(SKILL_UNAVAILABLE_REASON));}
    // Persist before the call so a reload or a lost response keeps the same id.
    const draft=drafts.write(threadKey,raw);
    if(!draft)return;
    setPending(true);
    try{
      if(await onSend(raw,draft.clientMessageId,resolved.skillId,intent)){
        // A successful send clears the submitted text only. Text typed while the
        // request was in flight is a new draft and must survive the response.
        const latest=drafts.read(threadKey);
        drafts.clear(threadKey);
        if(latest&&latest.boundText!==raw)drafts.write(threadKey,latest.text);
        setText(current=>current===raw?'':current);
        setCurrentSkill(current=>current===resolved.skillId?null:current);
        setSkillNotice('');
      }
    }finally{setPending(false);}
  }
  function choose(command:SkillCommand|undefined){
    if(!command||!canWrite||busy)return;
    const insertion=commandInsertion(command);
    if(!insertion)return;
    setSkillNotice('');
    change(insertion.text);
    setCurrentSkill(insertion.skillId);
    setMenuDismissed(true);
    area.current?.focus();
  }
  function onKeyDown(event:KeyboardEvent<HTMLTextAreaElement>){
    if(menuKeyIgnoredDuringComposition(event.nativeEvent.isComposing))return;
    if(menuOpen){
      if(event.key==='Enter'&&visible.length===0){event.preventDefault();setMenuDismissed(true);return;}
      const action=skillMenuKey(event.key,active,visible.length);
      if(action.type==='move'){event.preventDefault();setActiveIndex(action.index);return;}
      if(action.type==='close'){event.preventDefault();setMenuDismissed(true);area.current?.focus();return;}
      if(action.type==='select'){event.preventDefault();choose(visible[action.index]);return;}
      if(event.key==='Enter'){event.preventDefault();return;}
    }
    if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();void submit(text,currentSkill,true,'send');}
  }
  const slashMatch=/^\/(\S*)$/.exec(text),slashOpen=slashMatch!==null;
  const menuCandidate=slashOpen&&commands.length>0&&!menuDismissed&&canWrite&&!busy;
  const menuOpen=menuCandidate;
  const matches=menuCandidate?filterSkillCommands(commands,slashMatch?.[1]??''):[];
  const {items:visible,more}=visibleSkillCommands(matches);
  const active=visible.length?Math.min(activeIndex,visible.length-1):-1;
  const menuGroups=groupSkillCommands(visible);
  const activeCommand=active>=0?visible[active]:null;
  // The textarea keeps the textbox role and focus; the combobox/listbox ARIA is spread
  // so assistive tech announces the owned listbox without changing the control role.
  const menuAria:Record<string,string|boolean|undefined>=menuOpen?{
    'aria-haspopup':'listbox','aria-expanded':true,'aria-controls':'conversation-skill-menu',
    'aria-activedescendant':activeCommand?`conversation-skill-option-${activeCommand.id}`:undefined,
  }:{};
  return <section className="conversation-compose" aria-label={t('Message composer')} style={{minWidth:0,maxWidth:'100%'}}>
    {capabilityNotice&&<p className="conversation-compose-notice" role="status">{t(capabilityNotice)}{capability==='unavailable'&&<button type="button" onClick={onRetryCapability}>{t('Retry')}</button>}</p>}
    {notice&&<p className="conversation-compose-notice" role="status">{t(notice)}</p>}
    {skillNotice&&<p className="conversation-compose-notice" role="status">{skillNotice}</p>}
    {attachment?.notice&&<p className="conversation-compose-notice" role="status"><span style={{minWidth:0,overflowWrap:'anywhere'}}>{t(attachment.notice)}</span>
      {attachment.retryable&&<button type="button" onClick={attachment.onRetry}>{t('Retry attachment')}</button>}</p>}
    {capability==='absent'&&!editChips&&<p className="conversation-compose-note">{t('Continuous replies are unavailable here. Your messages are saved as notes.')}</p>}
    {!drafts.available&&<p className="conversation-compose-note">{t('This browser will not keep unsent text after reload.')}</p>}
    {(editChips||text.trim()==='')&&!slashOpen&&chips.length>0&&<div className={editChips?'conversation-chips conversation-contextual-chips':'conversation-chips'} role="group" aria-label={t('Quick actions')} data-skill-ids={chips.some(chip=>chip.skillId)?'ready':'pending'}>
      {chips.slice(0,8).map(chip=><button type="button" key={chip.key} disabled={busy||!canWrite} aria-pressed={editChips&&chip.skillId?currentSkill===chip.skillId:undefined} onClick={()=>{if(editChips){if(!text.trim())change(chip.prompt);setCurrentSkill(chip.skillId);area.current?.focus();}else void submit(chip.prompt,chip.skillId,false,'send');}}><Sparkles size={13} aria-hidden="true"/>{t(chip.label)}</button>)}
    </div>}
    <div className="conversation-compose-box" style={{minWidth:0,maxWidth:'100%',boxSizing:'border-box'}}>
      <div className="conversation-compose-context"><span className="conversation-project">{projectName??t('This project')}</span>{companyName&&<span className="conversation-company" aria-label={t('Linked company')}><Building2 size={12} aria-hidden="true"/>{companyName}</span>}{capability==='absent'&&<span className="pill gray">{t('Notes only')}</span>}</div>
      {attachment?.busy&&<div role="progressbar" aria-label={attachment.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={attachment.percent}
        style={{height:4,width:'100%',maxWidth:'100%',minWidth:0,boxSizing:'border-box',background:'var(--buyeros-border)',borderRadius:2,overflow:'hidden',marginTop:2}}>
        <span style={{display:'block',height:'100%',width:`${attachment.percent}%`,maxWidth:'100%',background:'var(--buyeros-accent)',transition:'width .2s'}}/>
      </div>}
      {menuOpen&&<div style={{minWidth:0,maxWidth:'100%',border:'1px solid var(--buyeros-border)',borderRadius:'var(--buyeros-radius-small)',background:'var(--buyeros-surface)',padding:4,maxHeight:260,overflowY:'auto',boxSizing:'border-box'}}>
        <div role="listbox" id="conversation-skill-menu" aria-label={t(SKILL_MENU_LABEL)} style={{minWidth:0,maxWidth:'100%'}}>
          {menuGroups.map(group=><div role="group" key={group.categoryId} aria-label={group.label}>
            {group.items.map(command=>{
              const index=visible.indexOf(command),selected=index===active;
              return <div role="option" key={command.id} id={`conversation-skill-option-${command.id}`}
                aria-selected={selected} aria-disabled={!command.available}
                onMouseDown={event=>{event.preventDefault();if(command.available)choose(command);}}
                style={{display:'flex',flexDirection:'column',gap:1,minWidth:0,padding:'5px 7px',borderRadius:4,cursor:command.available?'pointer':'not-allowed',
                  background:selected?'var(--buyeros-accent-soft)':'transparent',opacity:command.available?1:.55,overflowWrap:'anywhere'}}>
                <span style={{fontSize:12,fontWeight:600}}>{command.label}</span>
                {!command.available&&<small style={{fontSize:11,color:'var(--buyeros-muted)'}}>{command.reason}</small>}
              </div>;
            })}
          </div>)}
        </div>
        {visible.length===0&&<p style={{margin:'4px 6px',fontSize:12,color:'var(--buyeros-muted)'}}>{t(SKILL_MENU_EMPTY)}</p>}
        {more>0&&<p style={{margin:'4px 6px 2px',fontSize:11,color:'var(--buyeros-muted)'}}>{skillMoreLabel(more,locale)}</p>}
      </div>}
      <label className="conversation-sr" htmlFor="conversation-message">{t('Message BuyerOS')}</label>
      <textarea id="conversation-message" ref={area} rows={2} maxLength={4000} value={text} disabled={!canWrite}
        aria-describedby="conversation-compose-help" placeholder={t('Ask about this project, or choose a quick action')}
        {...menuAria} onChange={event=>change(event.target.value)} onKeyDown={onKeyDown}
        onBlur={()=>setMenuDismissed(true)}/>
      <div className="conversation-compose-actions" style={{minWidth:0}}>
        <small id="conversation-compose-help">{t('Enter to send · Shift+Enter for a new line')}</small>
        {attachment?.visible&&!attachment.busy&&<label htmlFor="conversation-attach" style={{display:'inline-flex',alignItems:'center',flex:'0 1 auto',minWidth:0,maxWidth:'100%',cursor:canWrite?'pointer':'default',padding:'0 4px'}}>
          <Paperclip size={16} aria-hidden="true"/>
          {/* Zero-size anchored wrapper: the native input can never contribute intrinsic width. */}
          <span style={{position:'absolute',width:0,height:0,overflow:'hidden',clip:'rect(0 0 0 0)',whiteSpace:'nowrap'}}>
            <input id="conversation-attach" type="file" accept={UPLOAD_ACCEPT}
              aria-label={t('Attach document')} disabled={!canWrite}
              onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)attachment.onFile(file);}}/>
          </span>
        </label>}
        {sendFailed&&!sending&&<button type="button" className="conversation-retry" disabled={busy||!canWrite} onClick={()=>onRetry?onRetry():void submit(text,currentSkill,true,lastIntent.current??undefined)}>{t('Retry send')}</button>}
        <button type="button" className="live-primary conversation-send" disabled={busy||!canWrite||sendBlocked||!text.trim()} aria-label={t(noteMode?'Save as note':busy?'Sending…':'Send message')} onClick={()=>void submit(text,currentSkill)}>
          <ArrowUp size={16} aria-hidden="true"/>{t(noteMode?'Save as note':busy?'Sending…':'Send')}
        </button>
      </div>
    </div>
  </section>;
}
