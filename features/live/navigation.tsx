import type {LucideIcon} from 'lucide-react';
import {Activity, Building2, ChartNoAxesCombined, FilePenLine, FileText, LayoutDashboard, ListChecks, Mail, MessagesSquare, Search, Settings, Wrench} from 'lucide-react';
import {discussionForPath, documentsForPath} from './conversation-home';
import {destinationLabels as labels} from '../workspace/destination-labels';

type Props = {
  t: (value:string)=>string;
  navigate: (path:string)=>void;
  pathname: string;
  authorized: boolean;
  projectKnown: boolean;
  canEdit: boolean;
  projectActive: boolean;
  canCreate: boolean;
  conversationHome?: boolean;
};

/** Groups follow the buyer workflow; the parent session and scope checks remain authoritative. */
export function LiveNavigation({t,navigate,pathname,authorized,projectKnown,canEdit,projectActive,canCreate,conversationHome=false}:Props){
  const runRoute=pathname==='/app/runs'||/^\/app\/discover\/[^/]+$/.test(pathname)&&!['new','edit'].includes(pathname.split('/')[3]);
  const item=(label:string,Icon:LucideIcon,path:string,active:boolean,disabled:boolean)=>
    <button className="live-nav-item" aria-current={active?'page':undefined} data-active={active} onClick={()=>navigate(path)} disabled={disabled}>
      <Icon size={18} aria-hidden="true"/><span>{t(label)}</span>
    </button>;
  const offer=item(labels.offer,FilePenLine,projectKnown?'/app/discover/edit':'/app/discover/new',pathname==='/app/discover/edit'||pathname==='/app/discover/new',!authorized || !(projectKnown?canEdit&&projectActive:canCreate));
  const runs=item(labels.runs,Activity,'/app/runs',runRoute,!projectKnown);
  const prospects=item(labels.prospects,Search,'/app/discover',pathname==='/app/discover',!projectKnown);
  const outreach=item(labels.outreach,Mail,'/app/outreach',pathname==='/app/outreach',!projectKnown);
  const marketPlans=item(labels.marketPlans,ListChecks,'/app/market-plans',pathname==='/app/market-plans',!projectKnown);
  const accounts=item(labels.accounts,Building2,'/app/accounts',pathname==='/app/accounts',!projectKnown);
  const results=item(labels.results,ChartNoAxesCombined,'/app/results',pathname==='/app/results',!projectKnown);
  const manage=<div className="live-nav-group" role="group" aria-label={t('Manage')}>
    <div className="nav-label" aria-hidden="true">{t('Manage')}</div>
    {item(labels.settings,Settings,'/app/settings',pathname==='/app/settings',!authorized)}
    {item(labels.operations,Wrench,'/app/operations',pathname==='/app/operations',!authorized)}
  </div>;
  if(conversationHome){
    const discussion=discussionForPath(pathname,true);
    return <nav aria-label={t('Workspace destinations')} className="live-nav live-nav-conversation">
      <div className="live-nav-group" role="group" aria-label={t('Workspace')}>
        <div className="nav-label" aria-hidden="true">{t('Workspace')}</div>
        {item(labels.gtmOverview,LayoutDashboard,'/app/overview',pathname==='/app/overview',!authorized||!projectKnown)}
        {item(labels.studio,MessagesSquare,'/app',!!discussion,!authorized||!projectKnown)}
      </div>
      <div className="live-nav-group" role="group" aria-label={t('Project tools')}>
        <div className="nav-label" aria-hidden="true">{t('Project tools')}</div>
        {marketPlans}
        {offer}
        {runs}
        {prospects}
        {outreach}
        {item(labels.documents,FileText,'/app/documents',documentsForPath(pathname),!projectKnown)}
        {results}
      </div>
      {accounts}
      {manage}
    </nav>;
  }
  return <nav aria-label={t('Workspace destinations')} className="live-nav">
    {item(labels.overview,LayoutDashboard,'/app',pathname==='/app',false)}
    <div className="live-nav-group" role="group" aria-label={t('Discover & review')}>
      <div className="nav-label" aria-hidden="true">{t('Discover & review')}</div>
      {marketPlans}
      {offer}
      {runs}
      {prospects}
    </div>
    <div className="live-nav-group" role="group" aria-label={t('Follow up')}>
      <div className="nav-label" aria-hidden="true">{t('Follow up')}</div>
      {outreach}
      {accounts}
      {results}
    </div>
    {manage}
  </nav>;
}
