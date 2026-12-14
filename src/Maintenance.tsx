import {useEffect,useRef,useState,type ReactNode} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {ArrowRight,BookOpen,Check,FilePlus2,FolderOpen,History,Search} from 'lucide-react';
import {t,useLanguage} from './i18n';
import {userMessage} from './user-messages';
import {translateDatabaseMessage} from './i18n-database-errors';
import {Modal} from './DatabaseModal';
import {stateLabel} from './species-labels';
import './maintenance.css';

type Item={id:string;name:string};
export type MaintenanceView={kind:'bulk'|'merge'}|{kind:'references';id?:string;name?:string}|
  {kind:'history';id:string;name:string}|{kind:'restore';version:string;id:string;name:string};
type Field={field:(string|number)[];before?:unknown;after?:unknown;unit?:string};
type Change=Item & {event:string;fields?:Field[];formula?:string;state?:string};
type Review={token?:string;changes:Change[];calculations?:string[];impacted?:string[];automatic?:string[];
  blocked?:string[];missing?:string[];incompatible?:string[];issues?:{message:string;severity:string;detail?:string}[]};
type Reference={id:string;text:string;doi:string;species:Item[];variants:number};
type Candidate={kind:string;name:string;formula:string;state:string;other?:string};
type Comparison={items:Candidate[];revision:string;source:string;path:string};
type Payload=Record<string,unknown>;
type Event={action:string;name?:string;when?:string;fields:Field[];source_revision?:string;event:string};
type Log={events:Event[];versions:{id:string;saved_at:string;database_modified_at:string;sha256:string}[];enabled:boolean;unavailable:number};
type Props={handleId:string;database:string;view:MaintenanceView;checked:Item[];pick:()=>Promise<string>;
  onClose:()=>void;onApplied:(summary:any,count:number)=>void;onVersions?:()=>void};
const kinds=()=>({
  new:t('仅对方有','Incoming only'),metadata:t('资料不同','Metadata differs'),conflict:t('计算定义不同','Calculation differs'),
  identity:t('同名异种','Identity mismatch'),renamed:t('同一 ID 异名','ID with another name'),
  local:t('仅当前库有','Local only'),equal:t('相同','Identical')
} as Record<string,string>);
const operations=()=>({
  cite:t('追加参考文献','Add a citation'),source:t('设置数据来源','Set data source'),tag:t('添加标签','Add a tag'),
  untag:t('移除标签','Remove a tag'),correct:t('更正文献','Correct citation'),unlink:t('解除引用','Unlink citation')
} as Record<string,string>);
const canMerge=(r:Candidate)=>['new','metadata','conflict'].includes(r.kind);
function actionLabel(row:Event){
  const labels:Record<string,string>={create:t('创建数据库','Database created'),'species.update':t('编辑记录','Record edited'),
    'species.create':t('新建记录','Record created'),'database.merge':t('合并数据库','Database merge'),
    'species.restore':t('恢复记录','Record restored'),'compose.commit':t('从系统数据库添加','Added from system database'),
    'import.commit':t('导入记录','Imported')};
  return labels[row.action]||operations()[row.action.replace('species.bulk.','')]||row.action;
}
function title(view:MaintenanceView){
  return {references:t('管理参考文献','Manage references'),bulk:t('批量编辑','Edit selected species'),
    merge:t('比较与合并数据库','Compare and merge databases'),history:t('修改历史','Record history'),
    restore:t('恢复单条记录','Restore a record')}[view.kind];
}
function fieldName(path:(string|number)[]){
  const labels:Record<string,string>={references:t('参考文献','References'),tags:t('标签','Tags'),notes:t('备注','Notes'),
    model:t('模型','Model'),parameters:t('参数','Parameters'),provenance:t('来源','Provenance'),source:t('数据来源','Data source'),
    reaction:t('形成反应','Reaction'),activity_parameters:t('活度参数','Activity parameters'),valid_tp:t('适用温压','T/P range'),
    name:t('名称','Name'),formula:t('化学式','Formula'),charge:t('电荷','Charge'),state:t('相态','Phase'),
    display_source:t('来源说明','Source label'),composition:'Composition',dependencies:t('依赖','Dependencies'),
    disabled:t('草稿','Draft'),type:t('类型','Type'),kind:t('类别','Kind'),provider:t('提供者','Provider'),
    raw:t('文献原文','Citation'),doi:'DOI'};
  return path.map(k=>typeof k==='number'?k+1:labels[k]||k).join(' / ');
}
function value(x:unknown){
  if(x===undefined)return <em>—</em>;
  if(x==='')return <em>{t('空文本','Empty text')}</em>;
  if(typeof x==='boolean')return x?t('是','Yes'):t('否','No');
  if(Array.isArray(x)&&x.every(y=>typeof y==='string'))return x.join(' · ')||'—';
  const s=typeof x==='string'?x:JSON.stringify(x,null,2);
  return s.length>220?<details><summary>{s.slice(0,80)}…</summary>{s}</details>:s;
}
function Fields({rows,left,right}:{rows:Field[];left?:string;right?:string}){
  if(!rows.length)return <p>{t('字段相同。','All fields match.')}</p>;
  const side=rows.every(x=>!('before' in x))?'after':rows.every(x=>!('after' in x))?'before':null;
  if(side&&rows.some(x=>x.field.length===1&&x.field[0]==='name')){
    const items=rows.filter(x=>x[side]!==''&&x[side]!=null&&
      (typeof x[side]!=='object'||Object.keys(x[side] as object).length));
    return <table className="change-fields">
      <thead><tr><th>{t('字段','Field')}</th><th>{side==='after'?right||t('新增内容','New value'):left||t('当前值','Current')}</th></tr></thead>
      <tbody>{items.map((x,i)=><tr key={i}><th scope="row">{fieldName(x.field)}</th><td>
        {x.field[0]==='state'?stateLabel(String(x[side])):value(x[side])}</td></tr>)}</tbody>
    </table>;
  }
  return <table className="change-fields">
    <thead><tr><th>{t('字段','Field')}</th><th>{left||t('当前值','Current')}</th><th>{right||t('应用后','Proposed')}</th></tr></thead>
    <tbody>{rows.map((x,i)=><tr key={i}><th scope="row">{fieldName(x.field)}{x.unit&&' · '+x.unit}</th><td>{value(x.before)}</td><td>{value(x.after)}</td></tr>)}</tbody>
  </table>;
}
function List({rows,render}:{rows:any[];render:(x:any,i:number)=>ReactNode}){
  const [limit,setLimit]=useState(60);
  return <>{rows.slice(0,limit).map(render)}
    {rows.length>limit&&<button type="button" className="lib-link" onClick={()=>setLimit(limit+60)}>
      {t("显示更多","Show more")} · {limit} / {rows.length}</button>}</>;
}
function Names({names,label}:{names?:string[];label:string}){
  return names?.length?<details className="maintenance-names" open={names.length<6}><summary>{label} · {names.length}</summary>
    <div>{names.join(' · ')}</div></details>:null;
}
function Find({query,change,hint}:{query:string;change:(value:string)=>void;hint:string}){
  return <label className="maintenance-search"><Search/><input type="search" aria-label={hint} placeholder={hint}
    value={query} onChange={e=>change(e.target.value)}/></label>;
}
function Citation({text,doi,update}:{text:string;doi:string;update:(text:string,doi:string)=>void}){
  return <>
    <label>{t("完整参考文献","Full citation")}<textarea rows={4} value={text} onChange={e=>update(e.target.value,doi)}/></label>
    <label>DOI<input placeholder="10.…" value={doi} onChange={e=>update(text,e.target.value)}/></label>
  </>;
}
function ReviewBody({review}:{review:Review}){
  const changes=[...review.changes].sort((a,b)=>Number(a.event==='added')-Number(b.event==='added')||a.name.localeCompare(b.name));
  const blocked=!!(review.blocked?.length||review.missing?.length||review.incompatible?.length);
  return <div className="change-review">
    {blocked&&<div className="review-warning" role="alert">
      <Names names={review.blocked} label={t('依赖有冲突。请返回并逐项核对，或取消相关选择','Conflicting dependencies. Review each one or deselect the affected species')}/>
      <Names names={review.missing} label={t('对方库缺少所需的依赖','Dependencies missing from the incoming database')}/>
      <Names names={review.incompatible} label={t('依赖缺失或参数已变化。请先核对这些记录','Required records are missing or have changed. Review them first')}/>
    </div>}
    {!blocked&&!review.changes.length&&<p role="status">{t('没有需要写入的更改。','No changes to apply.')}</p>}
    {!!review.changes.length&&<>
      <div className="review-stats">
        <strong>{t('涉及记录','Affected records')} · {review.changes.length}</strong>
        {review.calculations?.length?<strong className="review-warning">{t('替换计算定义','Calculation definitions replaced')} · {review.calculations.length}</strong>
        :<span>{t('保留已有计算定义','Existing calculation definitions retained')}</span>}
      </div>
      <Names names={review.automatic} label={t('随选择加入的依赖','Required additions')}/>
      <Names names={review.impacted} label={t('以下记录依赖修改后的参数','Other species that use the changed definitions')}/>
      {review.issues?.map((issue,i)=><div role={issue.severity==='error'?'alert':'note'} key={i} className="review-warning">{translateDatabaseMessage(issue.message)}
        {issue.detail&&<details><summary>{t('技术详情','Technical details')}</summary>{issue.detail}</details>}</div>)}
      <div className="change-events"><List rows={changes} render={(c:Change,i)=>{
        const label=c.event==='added'?[t('新增','New'),c.formula,c.state&&stateLabel(c.state)].filter(Boolean).join(' · '):
          t('修改字段','Fields changed')+' · '+c.fields?.length;
        const heading=<><strong>{c.name}</strong>　{label}</>;
        return c.fields?.length?<details key={c.id} open={i===0&&review.changes.length<=5}>
          <summary>{heading}</summary><Fields rows={c.fields}/>
        </details>:<p key={c.id}>{heading}</p>;
      }}/></div>
    </>}
  </div>;
}

export function Maintenance({handleId,database,view,checked,pick,onClose,onApplied,onVersions}:Props){
  const language=useLanguage();
  const [review,setReview]=useState<Review>();
  const [refs,setRefs]=useState<Reference[]>([]),[current,setCurrent]=useState('');
  const [log,setLog]=useState<Log>(),[version,setVersion]=useState(view.kind==='restore'?view.version:'');
  const [compare,setCompare]=useState<Comparison>(),[detail,setDetail]=useState<{row:Candidate;fields:Field[]}>();
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('incoming');
  const [ids,setIds]=useState<string[]>(checked.map(r=>r.id)),[names,setNames]=useState<string[]>([]);
  const [operation,setOp]=useState(view.kind==='references'?'correct':'cite');
  const [text,setText]=useState(''),[doi,setDoi]=useState(''),[input,setInput]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [linked,setLinked]=useState(view.kind==='references'&&!!view.id);
  const pending=useRef(0),loading=useRef(false);
  const call=<T,>(payload:Payload)=>invoke<T>('rtdb_maintain',{handleId,payload});
  const date=(stamp?:string)=>stamp?new Date(stamp).toLocaleString(language==='en'?'en-AU':'zh-CN'):t('尚未保存','Unsaved');
  const run=async <T,>(fn:()=>Promise<T>,done:(result:T)=>void)=>{
    if(loading.current)return;
    loading.current=true;
    const serial=++pending.current;
    setBusy(true);setError('');
    try{const result=await fn();if(serial===pending.current)done(result);}
    catch(e){if(serial===pending.current&&String(e)!=='Error: cancelled')setError(userMessage(e));}
    finally{if(serial===pending.current){loading.current=false;setBusy(false);}}
  };
  const preview=(request:Payload)=>run(()=>call<Review>({action:'preview',...request}),setReview);
  const restore=(v:string)=>'id' in view&&preview({kind:'restore',species_id:view.id,version_id:v});
  const choose=(item?:Reference)=>{
    setCurrent(item?.id||'');setText(item?.text||'');setDoi(item?.doi||'');
    const ids=item?.species.map(x=>x.id)||[];
    setIds(view.kind==='references'&&view.id&&ids.includes(view.id)?[view.id]:ids);
    setOp('correct');setError('');
  };
  const fetchLog=()=>run(()=>call<Log>({action:'history',species_id:'id' in view?view.id:''}),result=>{
    setLog(result);setVersion(result.versions[0]?.id||'');
  });
  const fetchRefs=()=>run(()=>call<{items:Reference[]}>({action:'references'}),({items})=>{
    setRefs(items);
    const first=items.find(x=>view.kind==='references'&&x.species.some(s=>s.id===view.id));
    if(view.kind==='references')choose(view.id?first:items[0]);
  });
  useEffect(()=>{
    if(view.kind==='references'||view.kind==='bulk')void fetchRefs();
    if(view.kind==='history')void fetchLog();
    if(view.kind==='restore')void restore(view.version);
    return ()=>{pending.current++;loading.current=false;};
  },[handleId]);
  const chooseFile=()=>run(async()=>{
    const path=await pick();
    return {...await call<Comparison>({action:'compare',path}),path};
  },result=>{setCompare(result);setDetail(undefined);setNames([]);setQuery('');setFilter(result.items.some(x=>x.kind!=='local'&&x.kind!=='equal')?'incoming':'all');});
  const inspect=(row:Candidate)=>compare&&run(()=>call<{fields:Field[]}>({action:'inspect',name:row.name,
    path:compare.path,revision:compare.revision}),({fields})=>setDetail({row,fields}));
  const update=(s:string,d:string)=>{setText(s);setDoi(d);};
  const submit=()=>{
    if(view.kind==='merge'&&compare)return preview({kind:'merge',names,path:compare.path,revision:compare.revision});
    if(view.kind==='history'||view.kind==='restore')return restore(version);
    return preview({kind:'bulk',operation,ids,text,doi,value:input,reference:current});
  };
  const apply=()=>review?.token&&run(()=>call<{summary:any;updated:number;added:number}>({action:'apply',token:review.token}),
    result=>onApplied(result.summary,result.added+result.updated));
  const matches=(...values:string[])=>!query.trim()||values.join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const onlyLinked=(r:Reference)=>view.kind==='references'&&view.id&&r.species.some(s=>s.id===view.id);
  const candidates=refs.filter(r=>(!linked||onlyLinked(r))&&matches(r.text,r.doi,...r.species.map(x=>x.name)));
  const selected=candidates.find(x=>x.id===current);
  const entries=(compare?.items||[]).filter(x=>(filter==='all'||(filter==='incoming'?x.kind!=='equal'&&x.kind!=='local':filter==='changes'?x.kind!=='equal':filter==='selected'?names.includes(x.name):filter===x.kind))&&matches(x.name,x.formula,x.other||''));
  const shown=entries.filter(x=>x.kind==='new'||x.kind==='metadata').map(x=>x.name);
  const toggle=(xs:string[],x:string)=>xs.includes(x)?xs.filter(v=>v!==x):[...xs,x];
  const previewReady=view.kind==='merge'?names.length>0:
    view.kind==='history'||view.kind==='restore'?!!version:
    !!ids.length&&(view.kind!=='references'||!!selected)&&
    (operation==='unlink'||(['cite','correct'].includes(operation)?!!(text.trim()||doi.trim()):!!input.trim()));
  const source=view.kind==='references';
  const referenceActive=view.kind==='bulk'||source;
  const summary='name' in view&&view.name?view.name:database;
  const bulkIds=new Set(ids);
  return <Modal wide title={review?t('确认更改','Review changes'):title(view)} onClose={onClose} busy={busy} error={error}>
    <div className="maintain">
      <div className="maintain-context"><strong>{summary}</strong>
        {compare?<span title={compare.path}>{t('待合并的库','Incoming')} · {compare.source} · {compare.revision.slice(0,10)}</span>:
          summary!==database?<span>{database}</span>:null}
      </div>
      {review?<ReviewBody review={review}/>:<>
        {referenceActive&&<div className="maintain-grid">
          <div className="maintenance-picker">
            {source?<><Find hint={t('搜索作者、DOI 或 species','Find an author, DOI or species')} query={query} change={setQuery}/>
              {view.id&&<label className="maintain-check"><input type="checkbox" checked={linked}
                onChange={e=>{setLinked(e.target.checked);setQuery('');choose(e.target.checked?refs.find(onlyLinked):refs[0]);}}/>
                {t('仅此 species 的文献','References for this species only')}</label>}
              <div className="maintenance-list">
                <List key={query} rows={candidates} render={(r:Reference)=>
                  <button key={r.id} aria-pressed={r.id===current} onClick={()=>r.id!==current&&choose(r)}>
                    <span>{r.text||r.doi}</span><small>{r.species.length} species {r.variants>1&&<>· {t('相同 DOI 有其他写法','Other citations share this DOI')}</>}</small>
                  </button>}/>
                {!busy&&!candidates.length&&<p>{t('没有匹配的文献。','No matching citations.')}</p>}
              </div>
            </>:<>
              <strong>{t('应用到','Apply to')} · {ids.length} / {checked.length}</strong>
              <div className="maintenance-list"><List rows={checked} render={(s:Item)=><label className="maintain-check" key={s.id}>
                <input type="checkbox" checked={bulkIds.has(s.id)} onChange={()=>setIds(toggle(ids,s.id))}/>{s.name}</label>}/></div>
            </>}
          </div>
          <div className="maintenance-editor">
            {source&&!selected?<p><BookOpen/>{t('选择一条文献查看引用。要添加新文献，请在列表勾选 species 后点“批量编辑”。','Select a citation to view its links. To add a citation, check species in the database and choose Edit selected.')}</p>:<>
              <label>{t('操作','Action')}<select value={operation} onChange={e=>{setOp(e.target.value);setError('');setInput('');}}>
                {(source?['correct','unlink']:['cite','source','tag','untag']).map(op=><option key={op} value={op}>{operations()[op]}</option>)}
              </select></label>
              {operation==='cite'&&refs.length>0&&<label>{t('复用已有文献','Reuse a citation')}
                <select value={current} onChange={e=>{
                  const r=refs.find(x=>x.id===e.target.value);setCurrent(e.target.value);update(r?.text||'',r?.doi||'');
                }}>
                  <option value="">{t('输入新文献','Enter a new citation')}</option>
                  {refs.map(r=><option key={r.id} value={r.id}>{(r.text||r.doi).slice(0,112)}</option>)}
                </select></label>}
              {operation==='unlink'?<p className="review-warning">{t('仅解除勾选记录与这条文献的关联。保留 species 和其他引用。','Unlink this citation from checked species only. Species and all other references are preserved.')}</p>
                :['cite','correct'].includes(operation)?<Citation text={text} doi={doi} update={(s,d)=>{update(s,d);if(!source)setCurrent('');}}/>
                :<label>{operation==='source'?t('数据来源','Data source'):t('标签','Tag')}<input value={input} onChange={e=>setInput(e.target.value)}/></label>}
              {source&&selected?<><div className="maintenance-row">
                <strong>{t('引用这条文献','Citing species')} · {ids.length} / {selected.species.length}</strong>
                <button className="lib-link" onClick={()=>setIds(ids.length===selected.species.length?[]:selected.species.map(x=>x.id))}>
                  {ids.length===selected.species.length?t('取消全选','Clear all'):t('全选','Select all')}</button>
              </div>
              <div className="maintenance-links"><List key={selected.id} rows={selected.species} render={(s:Item)=>
                <label className="maintain-check" key={s.id}><input type="checkbox" checked={bulkIds.has(s.id)}
                  onChange={()=>setIds(toggle(ids,s.id))}/>{s.name}</label>}/></div></>
              :<p>{operation==='source'?t('替换勾选记录的数据来源说明。模型和原始计算链接保留。','Replace the source label on checked records. Models and calculation links are retained.'):
                operation==='cite'?t('已有相同引用的记录会自动跳过。','Records with this citation are skipped.'):t('标签可用于搜索。','Tags are searchable.')}</p>}
            </>}
          </div>
        </div>}

        {view.kind==='merge'&&(!compare?<div className="maintenance-start"><FilePlus2 size={32}/>
          <p>{t('选择一个 .rtdb 文件，查看与当前数据库的差异。合并时只修改当前库，保留对方文件和未选记录。','Choose an .rtdb file to compare with the current database. Merging keeps the other file and unselected records intact.')}</p>
          <button className="primary" onClick={chooseFile}><FolderOpen/>{t('选择数据库','Choose database')}</button></div>:<>
          <div className="maintenance-row">
            <Find query={query} change={setQuery} hint={t('搜索名称或化学式','Find a name or formula')}/>
            <select aria-label={t('按差异筛选','Filter differences')} value={filter} onChange={e=>setFilter(e.target.value)}>
              <option value="incoming">{t('对方库中的差异','Incoming changes')} · {compare.items.filter(x=>x.kind!=='local'&&x.kind!=='equal').length}</option>
              <option value="changes">{t('全部差异','All differences')} · {compare.items.filter(x=>x.kind!=='equal').length}</option>
              <option value="selected">{t('已选','Selected')} · {names.length}</option>
              {Object.entries(kinds()).map(([k,v])=>{
                const n=compare.items.filter(x=>x.kind===k).length;
                return n>0?<option key={k} value={k}>{v} · {n}</option>:null;
              })}
              <option value="all">{t('全部记录','All records')} · {compare.items.length}</option>
            </select>
            <button className="lib-link" onClick={chooseFile}><FolderOpen/>{t('更换文件','Change file')}</button>
          </div>
          <div className="maintain-grid compare-files">
            <div className="maintenance-picker">
              <div className="maintenance-row">
                <button className="lib-link" disabled={!shown.length} onClick={()=>setNames([...new Set([...names,...shown])])}>
                  {t('选中筛选内的新增和资料差异','Select new and metadata matches')} · {shown.length}</button>
                {!!names.length&&<button className="lib-link" onClick={()=>setNames([])}>{t('清空','Clear')}</button>}
              </div>
              <div className="maintenance-list" key={query+filter}>
                {!entries.length&&<p>{t('没有匹配的记录。','No matching records.')}</p>}
                <List rows={entries} key={filter+query} render={(r:Candidate)=><div key={r.name} className="merge-choice">
                  <input type="checkbox" checked={names.includes(r.name)} aria-label={t('合并 ','Merge ')+r.name} disabled={!canMerge(r)}
                    onChange={()=>setNames(toggle(names,r.name))}/>
                  <button aria-pressed={detail?.row.name===r.name} onClick={()=>inspect(r)}>
                    <strong>{r.name}</strong><small className={r.kind==='conflict'?'review-warning':''}>{kinds()[r.kind]} · {r.formula} · {stateLabel(r.state)}</small>
                  </button>
                </div>}/>
              </div>
            </div>
            <div className="maintenance-editor">
              {detail&&entries.some(x=>x.name===detail.row.name)?<><strong>{detail.row.name} · {kinds()[detail.row.kind]}</strong>
                {detail.row.other&&<p>{t('当前库对应名称','Current name')} · {detail.row.other}</p>}
                {detail.row.kind==='conflict'&&<p className="review-warning">{t('选择这条记录会用对方的完整记录替换当前内容，包括文献和备注。保留当前 ID。','Selecting this replaces the entire local record, including references and notes. The local ID is kept.')}</p>}
                {detail.row.kind==='metadata'&&<p>{t('合并时补充文献、备注、标签和来源记录，保留当前参数。','Merge adds citations, notes, tags and provenance and keeps the current parameters.')}</p>}
                {['identity','renamed'].includes(detail.row.kind)&&<p className="review-warning">{t('身份冲突。请先核对名称、组成、相态与电荷。','Identity conflict. Check the name, composition, phase and charge before merging.')}</p>}
                <Fields rows={detail.fields} right={t('对方库','Incoming')}/>
              </>:<>
                <strong>{t('选择名称查看差异','Select a name to inspect differences')}</strong>
                <p>{t('勾选要合并的记录。新增项会一并带入缺少的依赖。已有记录的文献、标签和备注可补充合并。','Check the records to merge. New records include missing dependencies. Citations, tags and notes can be combined.')}</p>
                <p className="review-warning">{t('计算定义不同的记录须逐条勾选。合并会用对方的完整记录替换当前内容。','Calculation conflicts require individual selection. Each selected conflict replaces the entire local record.')}</p>
              </>}
            </div>
          </div>
        </>)}
        {view.kind==='history'&&log&&<>
          <div className="maintenance-row">
            <strong className="maintenance-history-title"><History/>{t('从保留的版本恢复这条记录','Restore this species from a saved version')}</strong>
            {log.versions.length>0?<select aria-label={t('选择版本','Choose version')} value={version} onChange={e=>setVersion(e.target.value)}>
              {log.versions.map(v=><option value={v.id} key={v.id}>{date(v.database_modified_at||v.saved_at)} · {v.sha256.slice(0,8)}</option>)}
            </select>:<span>{log.enabled?t('暂无可用版本','No saved versions available'):t('未开启历史版本','Version retention is off')}</span>}
          </div>
          {!!log.unavailable&&<p role="alert">{t('部分版本文件不可用。','Some version files are unavailable.')}</p>}
          <div className="change-events">
            <List rows={log.events} render={(event:Event,i)=><details key={i} open={i===0}>
              <summary><strong>{actionLabel(event)}</strong>　{date(event.when)}</summary>
              {event.name&&<p>{event.name}</p>}
              {event.source_revision&&<p>SHA-256 · {event.source_revision}</p>}
              {event.fields.length?<Fields rows={event.fields} left={t('修改前','Before')} right={t('修改后','After')}/>:
                <p>{t('此事件没有保存字段差异。','This event has no recorded field differences.')}</p>}
            </details>}/>
            {!log.events.length&&<p>{t('没有可追溯到此记录的历史事件。','There are no recorded events for this species.')}</p>}
          </div>
        </>}
      </>}
      <div className="maintenance-actions">
        {review?<><span>{t('应用后仍需保存数据库。','Save the database after applying changes.')}</span>
          <button className="secondary" onClick={()=>{
            if(view.kind==='restore'&&onVersions){onVersions();return;}
            setReview(undefined);setError('');
          }}>{t('返回','Back')}</button>
          {review.token&&<button className="primary" disabled={!!error} onClick={apply}><Check/>{t('应用更改','Apply changes')} · {review.changes.length}</button>}</>:
        <>{view.kind==='merge'&&compare&&<span>{t('已选','Selected')} · {names.length}</span>}
          {view.kind==='restore'&&onVersions&&<button className="secondary" onClick={onVersions}>{t('返回历史版本','Back to versions')}</button>}
          <button className="secondary" onClick={onClose}>{t('关闭','Close')}</button>
          {(view.kind!=='merge'||compare)&&<button className="primary" onClick={submit} disabled={!previewReady}>
            {view.kind==='restore'||view.kind==='history'?t('预览恢复','Preview restore'):t('预览更改','Preview changes')}<ArrowRight/>
          </button>}</>}
      </div>
    </div>
  </Modal>;
}
