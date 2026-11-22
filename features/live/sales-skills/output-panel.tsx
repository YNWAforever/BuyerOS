import type {SalesSchema as S} from '@/services/live/sales-transport';
export function nativePath(ref:S['NativeRef']){const id=encodeURIComponent(ref.id);switch(ref.surface){case 'buyer':return `/app/discover?buyer=${id}`;case 'run':return `/app/discover/${id}`;case 'draft':return `/app/outreach?draft=${id}`;case 'profile':return `/app/overview?profile=${id}`;case 'document':return `/app/discover/edit?document=${id}#offer-documents`;case 'list':return `/app/discover?list_id=${id}`;case 'export':return `/app/documents?export=${id}`;}}
export function outputPath(id:string,revision?:number){return `/app/documents/${encodeURIComponent(id)}${revision?`/versions/${revision}`:''}`;}
/** Render authored content as text, never executable Markdown/HTML or arbitrary links. */
export function Content({value,t}:{value:unknown;t:(s:string)=>string}){
 if(value===null||value===undefined)return <span>{t('Unknown')}</span>;
 if(typeof value!=='object')return <span>{typeof value==='boolean'?t(value?'Yes':'No'):String(value)}</span>;
 if(Array.isArray(value))return <ul>{value.map((v,i)=><li key={i}><Content value={v} t={t}/></li>)}</ul>;
 return <dl>{Object.entries(value).filter(([key])=>!(/(^id$|_ids?$|_digest$|_hash$|_basis$|^locator$|retention_class|fingerprint)/.test(key))).map(([k,v])=><div key={k}><dt>{t(k.replaceAll('_',' '))}</dt><dd><Content value={v} t={t}/></dd></div>)}</dl>;
}
export function outputTitle(output:S['OutputVersion'],t:(s:string)=>string){
 const content=output.availability==='available'?output.content:null;
 const summary=content&&'summary' in content&&typeof content.summary==='string'?content.summary.replace(/\s+/g,' ').trim():'';
 return summary.length>100?`${summary.slice(0,99).trimEnd()}…`:summary||t(output.kind.replaceAll('_',' '));
}
export function OutputRevision({output,t,locale}:{output:S['OutputVersion'];t:(s:string)=>string;locale:'en'|'zh-HK'}){
 const saved=output.saved_at;
 return <>{t('Revision')} {output.revision}{saved&&Number.isFinite(Date.parse(saved))&&<> · <time dateTime={saved}>
   {new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(saved))}
 </time></>}</>;
}
export function buyerOutputLabel(id:string,t:(s:string)=>string,labels:ReadonlyMap<string,string>){
 return labels.get(id)??`${t('Buyer')} ${id.slice(-8)}`;
}
export function OutputPanel({output,t,navigate,buyerLabels,locale='en'}:{
 output:S['OutputVersion'];t:(s:string)=>string;navigate:(p:string)=>void;buyerLabels?:ReadonlyMap<string,string>;locale?:'en'|'zh-HK';
}){
 return <article className="sales-output">
   <h2>{buyerLabels?outputTitle(output,t):t(output.kind.replaceAll('_',' '))}</h2>
   <p><OutputRevision {...{output,t,locale}}/> · {t(output.visibility==='thread'?'Discussion audience':'Project audience')}</p>
   {output.availability!=='available'?<p role="status">{t(output.availability.replaceAll('_',' '))}</p>:<>
     {output.kind==='document_understanding'&&<p>{t('Extracted passages are unverified. Review the original document.')}</p>}
     <Content value={output.content} t={t}/>
     {output.native_refs.map(ref=><button key={ref.surface+ref.id} onClick={()=>navigate(nativePath(ref))}>
       {ref.surface==='buyer'&&buyerLabels?t('Open {buyer}').replace('{buyer}',buyerOutputLabel(ref.id,t,buyerLabels)):`${t('Open')} ${t(ref.surface)}`}
     </button>)}
     <details><summary>{t('Sources')}</summary><Content value={output.citations} t={t}/></details>
     {output.dependencies.map(d=><button key={d.id+d.revision} onClick={()=>navigate(outputPath(d.id,d.revision))}>{t('Open saved source')} · {d.revision}</button>)}
   </>}
 </article>;
}
