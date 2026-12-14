import {ReactNode,useState} from 'react';
import {Folder,FolderOpen} from 'lucide-react';
import {t,useLanguage} from './i18n';
import {isStudyProject,type StudyProject} from './simulation-types';
import './history-groups.css';

type Entry={project?:StudyProject|null};
type Group<T>={id:string;name:string;rows:T[];count:number};

export function groupHistory<T extends Entry>(entries:T[],search:string,fields:(entry:T)=>unknown[]){
  // Both histories arrive newest first. Preserve that ordering within projects
  // and put the project with the most recent activity first.
  const groups=new Map<string,Group<T>>();
  const terms=search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  for(const entry of entries){
    const project=isStudyProject(entry.project)?entry.project:undefined;
    const id=project?.id??'';
    let group=groups.get(id);
    if(!group){
      group={id,name:project?.name.trim()??'',rows:[],count:0};
      groups.set(id,group);
    }
    group.count++;
    const text=[project?.name,id,...fields(entry)].filter(v=>typeof v==='string').join(' ').toLowerCase();
    if(terms.every(q=>text.includes(q)))group.rows.push(entry);
  }
  return [...groups.values()];
}

type Props<T extends Entry>={
  entries:T[];search:string;fields:(entry:T)=>unknown[];empty:ReactNode;children:(entry:T)=>ReactNode;
};

export function HistoryGroups<T extends Entry>({entries,search,fields,empty,children}:Props<T>){
  useLanguage();
  const [selected,setSelected]=useState<string|null>(null);
  const groups=groupHistory(entries,search,fields);
  const grouped=groups.some(g=>g.id);
  const filter=groups.length>1&&groups.some(g=>g.id===selected)?selected:null;
  const visible=groups.filter(g=>g.rows.length&&(filter===null||g.id===filter));
  const title=(g:Group<T>)=>g.name||t('未分配项目','No project');
  const names=new Map<string,number>();
  for(const g of groups)names.set(title(g),(names.get(title(g))||0)+1);
  const label=(g:Group<T>)=>g.id&&(names.get(title(g))??0)>1?title(g)+' · '+g.id:title(g);
  return <>
    {groups.length>1&&<label className="history-project-filter">
      <FolderOpen size={15} aria-hidden="true"/>{t('项目','Project')}
      <select aria-label={t('按项目筛选','Filter by project')} value={filter===null?'*':':'+filter}
        onChange={e=>setSelected(e.target.value==='*'?null:e.target.value.slice(1))}>
        <option value="*">{t('全部项目','All projects')} · {entries.length}</option>
        {groups.map(g=><option key={g.id} value={':'+g.id}>{label(g)} · {g.count}</option>)}
      </select>
    </label>}
    <div className="sim-history-list">
      {visible.map(g=><div key={g.id} className="history-project">
        {grouped&&<h3 title={g.id||undefined}><Folder size={14} aria-hidden="true"/>{label(g)}<span>{g.rows.length}</span></h3>}
        {g.rows.map(children)}
      </div>)}
      {!visible.length&&<p className="sim-list-empty">{empty}</p>}
    </div>
  </>;
}
