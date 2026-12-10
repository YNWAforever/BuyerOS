'use client';

import {Search} from 'lucide-react';
import {useEffect,useId,useRef,useState} from 'react';
import {LiveCancelled,type LiveClient} from '@/services/live/client';
import {projectSearchKinds,projectSearchPath,searchProjectRecords,type ProjectSearchResults} from '@/services/live/project-search';
import type {SessionScope} from '@/services/live/session';

const headings={prospect:'Prospects',account:'Accounts',opportunity:'Opportunities',document:'Offer documents',discussion:'Discussions'} as const;
export function ProjectSearch({client,session,workspace,project,projectName,locale,t,navigate}:{
  client:LiveClient;session:SessionScope;workspace:string;project:string;projectName:string;locale:'en'|'zh-HK';
  t:(value:string)=>string;navigate:(path:string)=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null),input=useRef<HTMLInputElement>(null);
  const read=useRef<AbortController|null>(null);
  const title=useId();
  const [query,setQuery]=useState(''),[results,setResults]=useState<ProjectSearchResults|null>(null);
  const [loading,setLoading]=useState(false),[failed,setFailed]=useState(false);
  useEffect(()=>()=>read.current?.abort(),[]);
  const hasResults=results&&projectSearchKinds.some(kind=>results[kind]?.items.length);
  const dateFormat=new Intl.DateTimeFormat(locale,{dateStyle:'medium'});
  function reset(){
    read.current?.abort();read.current=null;
    setQuery('');setResults(null);setLoading(false);setFailed(false);
  }
  async function search(){
    const value=query.trim();
    if(value.length<2||loading)return;
    const own=new AbortController();
    read.current?.abort();read.current=own;
    setLoading(true);setFailed(false);setResults(null);
    try{
      const next=await searchProjectRecords(client,session,value,own.signal);
      if(!own.signal.aborted)setResults(next);
    }catch(error){if(!own.signal.aborted&&!(error instanceof LiveCancelled))setFailed(true);}
    finally{if(!own.signal.aborted)setLoading(false);}
  }
  return <>
    <button type="button" ref={trigger} className="live-project-search-trigger" aria-haspopup="dialog" onClick={()=>{
      dialog.current?.showModal();input.current?.focus();
    }}><Search size={16} aria-hidden="true"/>{t('Search project')}</button>
    <dialog ref={dialog} className="live-project-search" aria-labelledby={title} onKeyDownCapture={event=>{
      if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.preventDefault();dialog.current?.close();}
    }} onClose={()=>{reset();trigger.current?.focus();}}>
      <div className="live-project-search-head">
        <h2 id={title}>{t('Search project')}</h2>
        <button type="button" onClick={()=>dialog.current?.close()}>{t('Close')}</button>
      </div>
      <p>{projectName}</p>
      <form role="search" onSubmit={event=>{event.preventDefault();void search();}}>
        <input ref={input} type="search" aria-label={t('Search by name or reference')} placeholder={t('Name or reference')}
          maxLength={200} value={query} onChange={event=>{
            read.current?.abort();setQuery(event.target.value);setResults(null);setLoading(false);setFailed(false);
          }}/>
        <button type="submit" disabled={loading||query.trim().length<2}>{t('Search')}</button>
      </form>
      {loading&&<p role="status">{t('Searching project…')}</p>}
      {failed&&<p role="alert">{t('Project search unavailable. Try again.')}</p>}
      {results&&!hasResults&&<p role="status">{t('No records match your search.')}</p>}
      {results&&projectSearchKinds.map(kind=>{
        const group=results[kind];if(!group?.items.length)return null;
        return <section key={kind}><h3>{t(headings[kind])}</h3>
          <ul>{group.items.map(item=>{
            const path=projectSearchPath(kind,item,workspace,project);
            return <li key={item.id}><a href={path} onClick={event=>{
              if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
              event.preventDefault();dialog.current?.close();navigate(path);
            }}>{item.title}</a>
              <span>{item.domain}{item.revision&&`${t('Revision')} ${item.revision}`}
                {item.dated_at&&<time dateTime={item.dated_at}>{dateFormat.format(new Date(item.dated_at))}</time>}</span>
            </li>;
          })}</ul>
          {group.more&&<p>{t('More records match. Refine your search.')}</p>}
        </section>;
      })}
    </dialog>
  </>;
}
