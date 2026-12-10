'use client';
import type {LiveProject, LiveWorkspace} from '@/services/live/mapping';

export type LoadState<T> = {kind:'loading'} | {kind:'ready'; items:T[]} | {kind:'error'; message:string};

type Props = {
  t: (value:string)=>string;
  workspace: string | null;
  project: string | null;
  workspaces: LoadState<LiveWorkspace>;
  projects: LoadState<LiveProject>;
  authorized: boolean;
  canCreate: boolean;
  accessChecking: boolean;
  accessError: string;
  notice: string;
  onWorkspace: (id:string)=>void;
  onProject: (id:string)=>void;
  onNewProject: ()=>void;
  onCheckAccess: ()=>void;
};

export function ProjectFields({t, projects, project, onProject, className}: Pick<Props, 't'|'projects'|'project'|'onProject'> & {className:string}) {
  const items = projects.kind === 'ready' ? projects.items : [];
  const unitOf = (item:LiveProject) => item.businessUnit?.id ?? 'unassigned';
  const selected = items.find(item => item.id === project);
  const currentUnit = selected ? unitOf(selected) : '';
  const hasUnits = items.some(item => item.businessUnit);
  const units = new Map(items.map(item => [unitOf(item), item.businessUnit?.name ?? t('Unassigned projects')]));
  const visible = hasUnits && currentUnit ? items.filter(item => unitOf(item) === currentUnit) : items;
  function chooseUnit(id:string) {
    const first = items.find(item => unitOf(item) === id);
    if (first) onProject(first.id);
  }
  return <>
    {hasUnits && <label className={className}><span>{t('Business unit')}</span>
      <select aria-label={t('Business unit')} value={currentUnit} onChange={event=>chooseUnit(event.target.value)}>
        {!currentUnit && <option value="">{t('Choose business unit')}</option>}
        {Array.from(units, ([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>}
    <label className={className}><span>{t('Project')}</span>
      <select aria-label={t('Project')} value={selected?.id ?? ''} onChange={event=>onProject(event.target.value)} disabled={projects.kind!=='ready'}>
        {!selected && <option value="">{t(projects.kind==='loading'?'Loading projects…':'Choose project')}</option>}
        {visible.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
  </>;
}

/**
 * One-time project context in the sidebar. The same labelled comboboxes carry the
 * workspace and project selection; the repeated selector panels are gone.
 */
export function ScopeSwitcher({t,workspace,project,workspaces,projects,authorized,canCreate,accessChecking,accessError,notice,onWorkspace,onProject,onNewProject,onCheckAccess}:Props){
  return <div className="live-scope" role="group" aria-label={t('Project context')}>
    {workspaces.kind==='loading'&&<p className="live-scope-status" role="status">{t('Loading workspaces…')}</p>}
    {workspaces.kind==='error'&&<><p className="live-scope-alert" role="alert">{t(workspaces.message)}</p><button type="button" className="live-scope-action" onClick={onCheckAccess} disabled={accessChecking}>{t('Retry loading workspaces')}</button></>}
    {workspaces.kind==='ready'&&<>
      <label className="live-scope-field"><span>{t('Workspace')}</span>
        <select aria-label={t('Workspace')} value={workspace||''} onChange={event=>onWorkspace(event.target.value)}>
          {!workspace&&<option value="">{t('Choose workspace')}</option>}
          {workspaces.items.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      {authorized&&<ProjectFields {...{t,projects,project,onProject}} className="live-scope-field"/>}
      {authorized&&<div className="live-scope-actions">
        {canCreate&&<button type="button" className="live-scope-action live-scope-new-project" onClick={onNewProject}>{t('New project')}</button>}
        <button type="button" className="live-scope-action" onClick={onCheckAccess} disabled={accessChecking}>{t(accessChecking?'Checking access…':'Check access')}</button>
      </div>}
    </>}
    {authorized&&projects.kind==='error'&&<p className="live-scope-alert" role="alert">{t(projects.message)}</p>}
    {(notice||accessError)&&<p className="live-scope-alert" role="alert">{t(notice||accessError)}</p>}
  </div>;
}
