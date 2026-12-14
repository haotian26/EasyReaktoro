import {useState} from 'react';
import {ArrowLeft,Bookmark,Check,Columns2,FolderPlus,FolderOpen,Pencil,Plus,Star,Trash2,X} from 'lucide-react';
import {Modal} from './DatabaseModal';
import {t,useLanguage,translateMessage} from './i18n';
import {HelpTip} from './HelpTip';
import {translateDatabaseMessage} from './i18n-database-errors';
import {family,type Filters,type SpeciesLibrary,type SpeciesKey} from './species-library';
import {CompareSpecies} from './CompareSpecies';
import type {TrialTP} from './database-reading';

type Props={lib:SpeciesLibrary;filters:Filters;query:string;handleId:string;tp:TrialTP;
  onFilters:(filters:Filters)=>void;onQuery:(value:string)=>void;onShare?:(names:string[])=>void;
  onBatch?:()=>void;onValidate:()=>void;onReset:()=>void;onShowFilters:()=>void};
type Edit={id:string;kind:'groups'|'presets';name:string;deleting?:boolean};
export function LibraryTools({lib,filters,query,handleId,tp,onFilters,onQuery,onShare,onBatch,onValidate,onReset,onShowFilters}:Props){
  useLanguage();
  const [dialog,setDialog]=useState<'manage'|'compare'|null>(null);
  const [edit,setEdit]=useState<Edit>();
  const [error,setError]=useState('');
  const ids=lib.selected.map(x=>x.id), count=ids.length;
  const active=lib.groups.find(g=>g.id===lib.active);
  const hasFilter=!!(filters.elements.length||filters.state!=='All'||filters.model!=='All'||filters.relation&&filters.relation!=='all'||filters.since||filters.until||query.trim());
  const open=(entry?:Edit)=>{setError('');setEdit(entry);setDialog('manage');};
  const close=()=>{setDialog(null);setEdit(undefined);};
  const action=(entry:Edit)=><>
    <button aria-label={t('重命名 ','Rename ')+entry.name} onClick={()=>open(entry)}><Pencil/></button>
    <button aria-label={t('删除 ','Delete ')+entry.name} onClick={()=>open({...entry,deleting:true})}><Trash2/></button>
  </>;
  const submit=()=>{
    if(!edit)return;
    if(edit.deleting){if(lib.remove(edit.id))open();return;}
    const message=lib.put(edit.name,edit.kind,edit.id,query);
    if(message){setError(message);return;}
    if(edit.id)open();else close();
  };
  if(lib.target)return <div className="library-toolbar related-bar">
    <button onClick={lib.back}><ArrowLeft/>{t("返回","Back")}</button>
    <span>{lib.target.name}</span>
    <button onClick={lib.clearTrail}>{t("返回原列表","Original list")}</button>
  </div>;
  return <>
    <div className="library-toolbar">
      <select className="lib-scope" aria-label={t('分组与已存筛选','Groups and saved filters')} value={lib.active}
        onChange={e=>{
          const value=e.target.value;
          const p=lib.presets.find(x=>x.id===value);
          if(p){
            lib.setActive('');onQuery(p.query);onFilters({...p.filters});
            if(p.filters.since||p.filters.until||p.filters.relation&&p.filters.relation!=='all'||p.filters.model!=='All'||p.filters.state!=='All')onShowFilters();
          }else lib.setActive(value);
        }}>
        <option value="">{t('全部 species','All species')}</option>
        {lib.groups.map(g=><option key={g.id} value={g.id}>{g.id==='favorites'?'★ ':''}{g.name} · {g.ids.length}</option>)}
        {count>0&&<option value="selection">{t('已勾选','Checked')} · {count}</option>}
        {!!lib.presets.length&&<optgroup label={t('应用已存筛选','Apply saved filter')}>
          {lib.presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </optgroup>}
      </select>
      <button className="lib-action" onClick={()=>open()} disabled={!lib.available||!lib.index||lib.loading}>
        {count?<FolderPlus/>:<FolderOpen/>}{count?t('加入分组','Add to group'):t('管理分组','Groups')}
      </button>
      {count>0&&onBatch&&<button className="lib-action" onClick={onBatch} disabled={lib.loading}><Pencil/>{t("批量编辑","Edit selected")}</button>}
      {count>0?<button className="lib-action emphasis" onClick={()=>setDialog('compare')} disabled={count<2||count>6||lib.loading}
        title={t('勾选 2 至 6 条记录并排比较','Check 2 to 6 records to compare side by side')}><Columns2/>{t('对比','Compare')}</button>
      :hasFilter&&<button className="lib-action" onClick={()=>open({name:'',kind:'presets',id:''})} disabled={!lib.available||!lib.index||lib.loading}>
        <Bookmark/>{t('保存筛选','Save filter')}</button>}
      {count>0?<button className="lib-clear" onClick={()=>lib.choose(ids,false)} aria-label={t('清除勾选','Clear checked species')}>
        {count} <X/></button>:<>{(hasFilter||active)&&<button className="lib-clear" onClick={onReset} title={t("清除搜索和筛选，返回全部 species","Clear search and filters and show all species")}>{t("重置","Reset")}</button>}
        <HelpTip label={t('分组和对比','Groups and comparison')}>{t('星标收藏。勾选多条记录可跨页分组、分享或对比。分组和筛选仅保存在本机，按数据库分别管理。','Star a favorite or check records across pages to group, share or compare. Groups and filters are stored locally for each database.')}</HelpTip></>}
    </div>
    {count>6&&<small className="lib-note">{t('可批量分组。并排比较时请保留 2 至 6 条。','Group all checked records or keep 2 to 6 for side-by-side comparison.')}</small>}
    {lib.index&&!lib.available&&<p className="lib-note" role="alert">{t('本机分组读取失败，已保留原设置。','Could not read local groups. Original settings are preserved.')}</p>}
    {lib.error?<p className="lib-note" role="alert">{lib.error} <button onClick={lib.retry}>{t('重新检查','Retry checks')}</button></p>
      :!!lib.issues.length&&<button className="lib-issues" onClick={onValidate}>{t('数据库检查','Database checks')} · {lib.issues.length} {t('项提示','findings')}</button>}
    {dialog==='compare'&&count>=2&&<CompareSpecies handleId={handleId} selected={lib.selected} initial={tp} onClose={close}/>}
    {dialog==='manage'&&<Modal title={edit?.deleting?t('确认删除','Confirm deletion'):edit?.id?t('重命名','Rename'):edit?.kind==='presets'?t('保存筛选','Save filter'):edit?t('新建分组','New group'):t('分组与已存筛选','Groups and saved filters')} onClose={close}>
      <div className="collection-dialog">
        {edit?<form onSubmit={e=>{e.preventDefault();submit();}}>
          {edit.deleting?<p>{t('删除“','Delete “')}{edit.name}{t('”？数据库中的 species 保持不变。','”? The database records will be kept.')}</p>:<>
            <input autoFocus value={edit.name} maxLength={80} aria-label={t('名称','Name')} placeholder={edit.kind==='groups'?t('分组名称','Group name'):t('筛选名称','Filter name')}
              onChange={e=>{setError('');setEdit({...edit,name:e.target.value});}}/>
            {error&&<p role="alert">{error}</p>}
            {!edit.id&&<p>{edit.kind==='presets'?t('保存当前搜索及筛选条件。重新使用时在全部 species 中查找。','Save this search and its filters. Applying it searches all species.'):
              count?t('已勾选的记录将加入新分组','Add checked species to this group')+' · '+count:t('创建空分组，之后可勾选记录加入。','Create an empty group and add records later.')}</p>}
          </>}
          <div className="modal-actions">
            <button type="button" className="secondary" onClick={()=>edit.id?open():close()}>{t('取消','Cancel')}</button>
            <button type="submit" className={edit.deleting?'danger':'primary'}>{edit.deleting?t('删除','Delete'):t('保存','Save')}</button>
          </div>
        </form>:<>
          <p>{count?t('已勾选','Checked species')+' · '+count:t('勾选列表中的记录后，可加入一个或多个分组。','Check species in the list to add them to one or more groups.')}</p>
          <div className="collection-list">
            {lib.groups.map(g=>{
              const set=new Set(g.ids);
              const contains=ids.filter(id=>set.has(id)).length;
              return <div key={g.id}>
                <button className="group-name" onClick={()=>{lib.setActive(g.id);close();}} title={g.name}>
                  {g.id==='favorites'?<Star/>:<FolderOpen/>}<span>{g.name}</span><small>{g.ids.length}</small>
                </button>
                {count>0&&contains<count&&<button className="group-add" aria-label={t("加入 ","Add to ")+g.name} onClick={()=>lib.editMembers(g.id,ids,true)}><Plus/>{t('加入','Add')}</button>}
                {contains>0&&<button aria-label={t("移出 ","Remove from ")+g.name} onClick={()=>lib.editMembers(g.id,ids,false)}>{contains===count&&<Check/>}{t('移出','Remove')} {contains}</button>}
                {g.id!=='favorites'&&action({id:g.id,name:g.name,kind:'groups'})}
              </div>;
            })}
            {!!lib.presets.length&&<h3>{t('已存筛选','Saved filters')}</h3>}
            {lib.presets.map(p=><div key={p.id}>
              <button className="group-name" onClick={()=>{lib.setActive('');onQuery(p.query);onFilters({...p.filters});onShowFilters();close();}}>
                <Bookmark/><span>{p.name}</span>
              </button>{action({id:p.id,name:p.name,kind:'presets'})}
            </div>)}
          </div>
          <div className="collection-actions">
            <button onClick={()=>open({name:'',id:'',kind:'groups'})}><Plus/>{t('新建分组','New group')}</button>
            {hasFilter&&<button onClick={()=>open({name:'',id:'',kind:'presets'})}><Bookmark/>{t('保存筛选','Save filter')}</button>}
          </div>
          <small>{t('仅保存在本机。删除分组不会删除 species。','Stored on this Mac. Deleting a group keeps its species.')}</small>
          <div className="modal-actions">
            {count>0&&onShare&&<button className="secondary" disabled={lib.selected.some(x=>x.disabled)} onClick={()=>{close();onShare(lib.selected.map(x=>x.name));}}>{t('分享所选记录…','Share checked records…')}</button>}
            <button className="primary" onClick={close}>{t('完成','Done')}</button>
          </div>
        </>}
      </div>
    </Modal>}
  </>;
}

export function MoreFilters({filters,change,local}:{filters:Filters;change:(f:Filters)=>void;local:boolean}){
  useLanguage();
  return <>
    <select value={filters.relation||'all'} aria-label={t('按依赖关系或状态筛选','Filter by dependency or status')} onChange={e=>change({...filters,relation:e.target.value as Filters['relation']})}>
      <option value="all">{t('全部记录','All records')}</option>
      <option value="requires">{t('引用其他 species','Uses other species')}</option>
      <option value="used">{t('被其他 species 引用','Used by other species')}</option>
      <option value="unused">{t('未被引用','Not used by other species')}</option>
      <option value="similar">{t('同式、同相、同电荷','Matching formula, phase and charge')}</option>
      <option value="unavailable">{t('模拟不可用','Unavailable in simulations')}</option>
      {local&&<option value="draft">{t('仅草稿','Drafts only')}</option>}
      {local&&<option value="issues">{t('检查发现问题','Validation findings')}</option>}
    </select>
    {local&&<div className="library-dates">
      <select aria-label={t('日期类型','Date field')} value={filters.dateField||'entered'} onChange={e=>change({...filters,dateField:e.target.value as Filters['dateField']})}>
        <option value="entered">{t('入库日期','Date added')}</option><option value="modified">{t('修改日期','Last modified')}</option>
      </select>
      <label data-empty={filters.since?'':t('起始日期','From')}><input type="date" aria-label={t('开始日期','From date')} value={filters.since||''} onChange={e=>change({...filters,since:e.target.value})}/></label>
      <span>–</span><label data-empty={filters.until?'':t('结束日期','Through')}><input type="date" aria-label={t('结束日期','Through date')} value={filters.until||''} min={filters.since} onChange={e=>change({...filters,until:e.target.value})}/></label>
      <HelpTip label={t('日期筛选','Date range')}>{t('按本机日期筛选，包含起止两天。日期未记录的 species 不参与日期筛选。','Includes both dates in local time. Records with no known date are excluded when a date is set.')}</HelpTip>
      {filters.since&&filters.until&&filters.since>filters.until&&<span role="alert">{t('结束日期早于开始日期。','End date precedes start date.')}</span>}
    </div>}
  </>
}


export function SpeciesAlternatives({lib,id,handleId,tp}:{lib:SpeciesLibrary;id?:string;handleId:string;tp:TrialTP}){
  const [compare,setCompare]=useState(false);
  const current=id&&lib.lookup.get(id);
  if(!current||!lib.index)return null;
  const list=lib.byFamily.get(family(current))||[];
  if(list.length<2)return null;
  const selected=[current,...list.filter(x=>x!==current)];
  return <div className="lib-related">
    <span>{t('同式、同相、同电荷','Same formula, phase and charge')} · {list.length}</span>
    {list.length<=6?<button className="lib-link" onClick={()=>setCompare(true)}><Columns2/>{t('对比同式记录','Compare matches')}</button>
    :<button className="lib-link" onClick={()=>lib.choose(list.map(x=>x.id),true)}>{t('勾选这些记录','Check these records')}</button>}
    {compare&&<CompareSpecies handleId={handleId} selected={selected} initial={tp} onClose={()=>setCompare(false)}/>}
  </div>;
}
export function SpeciesChecks({lib,species}:{lib:SpeciesLibrary;species:SpeciesKey}){
  const issues=lib.issues.filter(x=>x.species===species.name);
  const reason=lib.lookup.get(species.id)?.unavailable;
  if(lib.error)return <p role="alert">{lib.error}</p>;
  if(lib.loading||!lib.index)return <p role="status">{t("检查中…","Checking…")}</p>;
  return <div className="lib-checks">
    <h3>{t("记录检查","Record checks")}</h3>
    {reason&&!species.disabled&&<p>{t("模拟不可用","Unavailable in simulations")} · {translateMessage(reason)}</p>}
    {species.disabled&&<p>{t("草稿不参与计算或正式导出。","Drafts are excluded from calculations and final exports.")}</p>}
    {issues.length?issues.filter(x=>x.code!=="DISABLED_DRAFT").map((x,i)=><p key={i} role="alert">{translateDatabaseMessage(x.message)}</p>):
      <p>{t("自动检查未发现结构问题。","No structural issues detected.")}</p>}
    <p className="empty-note">{t("检查模型字段、形成反应和依赖关系。可在概览中指定温压试算。数值能否复现实验需另行核对。","Checks model fields, formation reactions and dependencies. Use Overview to test a temperature and pressure. Agreement with experiments requires independent evidence.")}</p>
  </div>;
}
