import {t as tr,useLanguage,translateMessage} from './i18n';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {FolderOpen,Search,Trash2,X} from 'lucide-react';
import {HistoryGroups} from './HistoryGroups';
import {historyDate,ResultHistoryEntry,resultStatus} from './result-history';
type Props={onCompare?:(paths:string[])=>void;entries:ResultHistoryEntry[];loading:boolean;error:string;busy:boolean;currentPath?:string;running:boolean;onClose:()=>void;onOpen:(entry:ResultHistoryEntry)=>void;onForget:(path:string)=>Promise<boolean>};
export function ResultHistory({onCompare,entries,loading,error,busy,currentPath,running,onClose,onOpen,onForget}:Props){
 useLanguage();
 const [selection,setSelection]=useState<string[]>([]);
 const eligible=entries.filter(e=>e.kind!=='workspace'&&e.completed!==0);
 const chosen=selection.filter(path=>eligible.some(e=>e.path===path));
 const canCompare=!!onCompare&&eligible.length>1&&!running;
 const toggle=(path:string)=>setSelection(chosen.includes(path)?chosen.filter(p=>p!==path):[...chosen,path]);
 const [search,setSearch]=useState(''),[removing,setRemoving]=useState('');const close=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null);
 useEffect(()=>{const previous=document.activeElement as HTMLElement|null;close.current?.focus();return()=>{if(previous?.isConnected)previous.focus();};},[]);
 useEffect(()=>{if(panel.current&&!panel.current.contains(document.activeElement))close.current?.focus();},[entries,removing,loading]);
 // Render above the workspace independently of its overflow and iframe layers.
 // The contents-only wrapper preserves the simulation controls' inherited styles.
 return createPortal(<div className="simulation-page" style={{display:'contents'}}><div className="sim-history-backdrop" onClick={onClose}><aside ref={panel} role="dialog" aria-modal="true" aria-label={tr("结果历史","Result history")} className="sim-history-panel result-history-panel" onClick={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();onClose();}if(e.key==='Tab'){const nodes=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)')];if(e.shiftKey&&document.activeElement===nodes[0]){e.preventDefault();nodes.at(-1)?.focus();}else if(!e.shiftKey&&document.activeElement===nodes.at(-1)){e.preventDefault();nodes[0]?.focus();}}}}>
 <header><div><h2>{tr("结果历史","Result history")}</h2><p>{tr("重新打开已保存的计算结果或图表工作区。","Reopen saved calculation results and chart workspaces.")}</p></div><button ref={close} className="sim-icon-btn" aria-label={tr("关闭结果历史","Close result history")} onClick={onClose}><X size={19}/></button></header>
 <div className="sim-history-tools"><label className="history-search"><Search size={15}/><input aria-label={tr("搜索结果历史","Search result history")} placeholder={tr("名称、项目、数据库或位置…","Name, project, database or location…")} value={search} onChange={e=>setSearch(e.target.value)}/></label><span className="history-count">{entries.length} {tr("份结果"," results")}</span></div>
 {error&&<div className="sim-message error" role="alert">{translateMessage(error)}</div>}{running&&<p className="history-context">{tr("当前计算完成或停止后，可以打开其他结果。","You can open another result when the current calculation finishes or stops.")}</p>}
 <HistoryGroups entries={entries} search={search} fields={e=>[e.name,e.path,e.database]}
    empty={loading?tr('正在读取结果历史…',"Loading result history…"):search.trim()?tr('没有匹配的结果。',"No matching results."):tr('运行模拟或打开已保存结果后，会出现在这里。',"Results appear here after you run a simulation or open saved results.")}>
    {entry=><article key={entry.path} className={entry.path===currentPath?'active':''}><button disabled={busy||running} onClick={()=>onOpen(entry)} title={entry.path}><strong>{entry.name}{entry.path===currentPath&&<small>{tr("当前","Current")}</small>}</strong><span className="result-history-meta"><span>{entry.kind==='workspace'?tr('图表工作区',"Chart workspace"):tr('计算结果',"Calculation results")}</span><span>{entry.status==='running'&&!(running&&entry.path===currentPath)?tr('上次未结束',"Previously unfinished"):resultStatus(entry.status)}</span>{typeof entry.database==="string"&&entry.database&&<span>{entry.database}</span>}{entry.completed!=null&&<span>{entry.completed.toLocaleString()}{entry.total!=null?` / ${entry.total.toLocaleString()}`:''} {tr("个平衡点"," equilibrium points")}</span>}</span>{historyDate(entry.opened_at)&&<time dateTime={entry.opened_at}>{tr("最近打开 · ","Last opened · ")}{historyDate(entry.opened_at)}</time>}<span className="result-history-path">{entry.path}</span></button><div className="history-entry-actions">{canCompare&&eligible.includes(entry)&&<label className="history-compare-choice">
     <input type="checkbox" checked={chosen.includes(entry.path)} disabled={busy||(!chosen.includes(entry.path)&&chosen.length>=6)}
       aria-label={tr('比较','Compare')+' '+entry.name} onChange={()=>toggle(entry.path)}/>
     {chosen[0]===entry.path?tr('基准','Baseline'):tr('比较','Compare')}</label>}<button className="text-btn" disabled={busy||running} onClick={()=>onOpen(entry)}><FolderOpen size={13}/>{tr("打开结果","Open results")}</button><button className="text-btn" disabled={!!removing} onClick={async()=>{setRemoving(entry.path);await onForget(entry.path);setRemoving('');}}><Trash2 size={13}/>{removing===entry.path?tr('正在移除…',"Removing…"):tr('移除记录',"Remove entry")}</button></div></article>}
  </HistoryGroups>
 <footer>{canCompare&&chosen.length?<div className="history-compare-bar">
   <span title={chosen[0]}>{tr('基准','Baseline')} · {eligible.find(e=>e.path===chosen[0])?.name}</span>
   <button className="text-btn" onClick={()=>setSelection([])}>{tr('清空','Clear')}</button>
   <button className="primary" disabled={chosen.length<2||busy} onClick={()=>onCompare(chosen)}>{tr('比较结果','Compare runs')} · {chosen.length} / 6</button>
 </div>:<span>{tr('移除记录会保留本地文件。','Removing an entry keeps the original files.')}</span>}</footer>
 </aside></div></div>,document.body);
}
