import {useState} from 'react';
import {Modal} from './DatabaseModal';
import {t} from './i18n';
import {newId,isStudyProject,type Config,type StudyProject} from './simulation-types';
import type {HistoryEntry} from './simulation-history';
import './research.css';

export const projectName=(entry:HistoryEntry)=>isStudyProject(entry.project)?entry.project.name:'';
export function ProjectEditor({config,entries,onClose,onApply}:{config:Config;entries:HistoryEntry[];onClose:()=>void;onApply:(value?:StudyProject)=>void}){
  const [draft,setDraft]=useState<StudyProject>(()=>config.project||{id:newId(),name:''});
  const [source,setSource]=useState('');
  const available=entries.filter(e=>isStudyProject(e.project));
  const fields=[
    ['assumptions',t('模型假设','Assumptions'),t('相平衡、传递方式或其他假设','Phase equilibria, transfers or other assumptions')],
    ['limits',t('适用范围与限制','Scope and limitations'),t('参数范围、缺少的数据或其他限制','Parameter ranges, missing data or other limits')]
  ] as const;
  return <Modal wide title={t('项目与备注','Project and notes')} onClose={onClose}>
    <div className="research-panel project-editor">
      {available.length>0&&<label>{t('沿用其他模拟的项目说明','Copy project notes from')}
        <select value={source} onChange={e=>{
          const entry=available.find(a=>a.id===e.target.value);
          setSource(e.target.value);setDraft(entry?.project?{...entry.project}:config.project||{id:newId(),name:''});
        }}>
          <option value="">{t('当前模拟','Current simulation')}</option>
          {available.map(e=><option key={e.id} value={e.id}>{projectName(e)} · {e.name} · {e.database.name}</option>)}
        </select></label>}
      <label>{t('项目名称','Project name')}<input value={draft.name} maxLength={100} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
      <label>{t('备注','Notes')}
        <textarea rows={3} maxLength={4000} value={draft.conditions||''} placeholder={t('样品、介质或实验条件','Sample, medium or experimental conditions')} onChange={e=>setDraft({...draft,conditions:e.target.value})}/></label>
      <details key={source} className="project-extra" open={!!(draft.assumptions||draft.limits)||undefined}>
        <summary>{t('模型假设与适用范围','Model assumptions and scope')}</summary>
        {fields.map(([key,title,hint])=><label key={key}>{title}
          <textarea rows={2} maxLength={4000} value={draft[key]||''} placeholder={hint} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>)}
      </details>
      <small>{t('项目用于分组。备注随设置和结果一起分享。','Projects group runs in History. Shared settings and results include your notes.')}</small>
      <div className="research-actions">
        {config.project&&<button className="text-btn" onClick={()=>onApply()}>{t('移除本模拟的项目说明','Remove notes from this simulation')}</button>}
        <span className="research-spacer"/>
        <button className="secondary" onClick={onClose}>{t('取消','Cancel')}</button>
        <button className="primary" disabled={!isStudyProject(draft)} onClick={()=>{
          const original=available.find(a=>a.id===source)?.project||config.project;
          onApply({...draft,name:draft.name.trim(),id:original&&draft.name.trim()!==original.name?newId():draft.id});
        }}>{t('应用','Apply')}</button>
      </div>
    </div>
  </Modal>;
}
