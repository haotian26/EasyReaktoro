import {useEffect, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {t,useLanguage} from './i18n';
import {userMessage} from './user-messages';

type Preview = {
  selection_count:number; export_count:number; token:string; dependencies:string[];
  local_paths:string[]; sensitive:string[]; no_reference:string[]; calibrations:string[];
};
export type ShareRequest = {handleId:string; names:string[]|null; includeCalibration:boolean};
export type ApprovedSelection = {request:ShareRequest;report:Preview};

export function PortableExport({handleId,busy,onReady,initialNames}:{
  initialNames?:string[];
  handleId:string;busy:boolean;onReady:(review:ApprovedSelection|null)=>void;
}){
  useLanguage();
  const [all,setAll]=useState(!initialNames?.length);
  const [names,setNames]=useState<string[]>(initialNames||[]);
  const [choices,setChoices]=useState<{name:string;formula:string;disabled?:boolean}[]>([]);
  const [query,setQuery]=useState('');
  const [includeCalibration,setCalibration]=useState(false);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [error,setError]=useState('');
  const [choiceError,setChoiceError]=useState('');
  useEffect(()=>{
    if(all)return;
    let active=true;
    setChoiceError('');
    invoke<{items:typeof choices}>('species_options',{handleId}).then(data=>{
      if(active)setChoices(data.items.filter(row=>!row.disabled));
    }).catch(e=>{if(active)setChoiceError(userMessage(e))});
    return ()=>{active=false};
  },[all,handleId]);
  useEffect(()=>{
    let active=true;
    setPreview(null);setError('');onReady(null);
    if(!all&&!names.length)return;
    const request={handleId, names:all?null:names, includeCalibration};
    const timer=setTimeout(()=>{
      invoke<Preview>('export_portable',request).then(report=>{
        if(!active)return;
        setPreview(report);
        if(!report.local_paths.length)onReady({report,request});
      }).catch(e=>{if(active)setError(userMessage(e))});
    },120);
    return ()=>{clearTimeout(timer);active=false;};
  },[handleId,all,names,includeCalibration,onReady]);
  const found=choices.filter(row=>(row.name+' '+row.formula).toLowerCase().includes(query.toLowerCase().trim()));
  return <fieldset disabled={busy} className="portable-export">
    <div className="portable-controls">
      <label>{t('导出范围','Export scope')}<select aria-label={t('导出范围','Export scope')} value={all?'all':'pick'} onChange={e=>{onReady(null);setAll(e.target.value==='all')}}>
        <option value="all">{t('全部非草稿 species','All non-draft species')}</option>
        <option value="pick">{t('选择 species','Select species')}</option>
      </select></label>
      <label><input type="checkbox" checked={includeCalibration} onChange={e=>{onReady(null);setCalibration(e.target.checked)}}/>{t('包含拟合数据','Include calibration data')}</label>
    </div>
    {!all&&<>
      <input type="search" aria-label={t('筛选待导出的 species','Filter species to export')} value={query} placeholder={t('搜索名称或化学式','Search names or formulas')} onChange={e=>setQuery(e.target.value)}/>
      <div className="portable-list">
        {found.map(row=><label key={row.name}>
          <input type="checkbox" checked={names.includes(row.name)} onChange={e=>{
            onReady(null);setNames(e.target.checked?[...names,row.name]:names.filter(n=>n!==row.name));
          }}/><span>{row.name}</span>
        </label>)}
        {!found.length&&(choiceError||t('无匹配项','No matches'))}
      </div>
    </>}
    {error?<p role="alert">{error}</p>:preview?<div className="portable-review" aria-live="polite">
      <strong>{t(`已选 ${preview.selection_count} · 自动补齐依赖 ${preview.dependencies.length} · 共 ${preview.export_count} 条`,`${preview.selection_count} selected · ${preview.dependencies.length} dependencies added · ${preview.export_count} total`)}</strong>
      {([
        [t('自动包含的依赖','Included dependencies'),preview.dependencies],
        [t('含本机路径，移除后可导出','Remove local paths before export'),preview.local_paths],
        [t('来源不明或可能含未公开数据','Unknown source or potentially private data'),preview.sensitive],
        [t('未列出有效文献','No citation listed'),preview.no_reference],
        [includeCalibration?t('包含拟合记录','Calibration data included'):t('已排除拟合记录','Calibration data excluded'),preview.calibrations],
      ] as [string,string[]][]).map(([title,items])=>items.length>0&&<details key={title}><summary>{title} · {items.length}</summary>
        <div className="portable-list">{items.map(name=><div key={name}>{name}</div>)}</div></details>)}
    </div>:<span>{!all&&!names.length?t('请至少选择一个 species','Select at least one species'):t('正在检查引用…','Checking dependencies…')}</span>}
    <small>{t('副本自动包含计算依赖、参数和文献，排除草稿、笔记、标签及原库历史。分享前请核对未发表数据和使用授权。','Includes required species, parameters and references. Omits drafts, notes, tags and history. Check unpublished data and permissions before sharing.')}</small>
  </fieldset>;
}
