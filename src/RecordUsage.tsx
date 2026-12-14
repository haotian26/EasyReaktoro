import {useEffect,useState} from 'react';
import {open} from '@tauri-apps/plugin-dialog';
import {t} from './i18n';
import {historyList} from './simulation-history';
import {loadResultHistory} from './result-history';
import {simulationCall,simulationError} from './simulation-api';

type Match={path:string;result:boolean;name:string;project?:string;direct:boolean;via:string[];comparison:string};
type Report={matches:Match[];unreadable:string[];skipped:number;dirty:boolean};
async function localUsagePaths(){
  const [hist,runs]=await Promise.all([historyList(),loadResultHistory()]);
  const paths=[...hist.entries.filter(e=>/^[A-Za-z0-9-]+$/.test(e.id)).map(e=>hist.directory+'/'+e.id+'.json'),
    ...runs.filter(r=>r.kind!=='workspace').map(r=>r.path)];
  return {paths:Array.from(new Set(paths)),missing:hist.unreadable};
}

// Informational only. Saving never depends on reading external results or remote volumes.
export function EditImpact({handleId,name}:{handleId:string;name:string}){
  const [summary,setSummary]=useState<{models:number;runs:number;partial:boolean}|null>(null);
  useEffect(()=>{
    let cancelled=false;
    const check=async()=>{
      try{
        const {paths,missing}=await localUsagePaths();
        if(cancelled||(!paths.length&&!missing))return;
        // Never queue large sweeps on the same bridge as the editor.
        if(paths.length>100){setSummary({models:0,runs:0,partial:true});return;}
        const report=await simulationCall<Report>('record_usage',{handle_id:handleId,name,paths});
        if(cancelled)return;
        const runs=report.matches.filter(m=>m.result).length;
        setSummary({models:report.matches.length-runs,runs,partial:!!missing||!!report.unreadable.length});
      }catch{if(!cancelled)setSummary({models:0,runs:0,partial:true});}
    };
    const timer=setTimeout(check,450);
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[handleId,name]);
  if(!summary)return null;
  const {models,runs,partial}=summary;
  if(!models&&!runs&&!partial)return null;
  return <small role="status" className="edit-usage">
    {(models>0||runs>0)&&<>{t('关联模拟 ','Linked simulations ')}{models}{t(' · 结果 ',' · Results ')}{runs}</>}
    {partial&&<> {t('请在「依赖关系」中核对未检查的历史。','Check remaining history in Dependencies.')}</>}
  </small>;
}

export function RecordUsage({handleId,name}:{handleId:string;name:string}){
  const [data,setData]=useState<Report>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [omitted,setOmitted]=useState(0);
  const compare=async(pick:'settings'|'results'|'history')=>{
    setBusy(true);setError('');
    try{
      let files:string[]=[],missing=0;
      if(pick==='history'){
        const history=await localUsagePaths();
        missing=history.missing;
        files=history.paths;
      }else{
        const result=await open({multiple:true,directory:pick==='results',
          ...(pick==='settings'?{filters:[{name:'EasyReaktoro',extensions:['json']}]}:{})});
        if(!result)return;
        files=result;
      }
      setData(undefined);setOmitted(missing);
      const report:Report={matches:[],unreadable:[],skipped:0,dirty:false};
      const paths=Array.from(new Set(files));
      for(let i=0;i<Math.max(1,paths.length);i+=100){
        const r=await simulationCall<Report>('record_usage',{handle_id:handleId,name,paths:paths.slice(i,i+100)});
        report.matches.push(...r.matches);report.unreadable.push(...r.unreadable);report.skipped+=r.skipped;report.dirty=r.dirty;
      }
      report.matches.sort((a,b)=>Number(b.comparison==='changed')-Number(a.comparison==='changed'));
      setData(report);
    }catch(e){setError(simulationError(e));}finally{setBusy(false);}
  };
  const status:Record<string,string>={same:t('本条参数一致','Record unchanged'),changed:t('计算参数已变，建议重算','Parameters changed. Rerun recommended'),
    unknown:t('缺少历史参数，需核对','No saved fingerprint'),custom:t('需核对自定义代码','Review custom code')};
  return <div className="research-panel record-usage">
    <div className="research-actions"><strong>{t('模拟使用情况','Used in simulations')}</strong><span className="research-spacer"/>
      <button className="secondary" disabled={busy} onClick={()=>compare('history')}>{t('检查本机历史','Check history')}</button>
      <button className="secondary" disabled={busy} onClick={()=>compare('settings')}>{t('选设置…','Settings…')}</button>
      <button className="secondary" disabled={busy} onClick={()=>compare('results')}>{t('选结果…','Results…')}</button>
    </div>
    {busy&&<small role="status">{t('正在比对依赖与参数…','Checking dependencies and parameters…')}</small>}
    {error&&<div role="alert" className="inline-error">{error}</div>}
    {data&&!busy&&<>
      <small>{data.dirty?t('含未保存的编辑。','Includes unsaved edits. '):''}
        {t('仅核对当前记录的计算参数。','Checks this record’s calculation parameters only. ')}
        {t('关联记录','Matches')} {data.matches.length} · {t('其他数据库','Other databases')} {data.skipped}
        {' · '}{t('未能读取','Unreadable')} {omitted+data.unreadable.length}</small>
      {data.matches.map(m=><details key={m.path}><summary>
        {m.result?t('结果','Run'):t('模拟','Model')} · {m.name} · <span className={m.comparison==='changed'?'research-warning':''}>{status[m.comparison]}</span>
      </summary>
        {m.project&&<div>{m.project}</div>}
        {m.direct?t('直接使用','Selected directly'):t('依赖或参考记录','Dependency or reference')}
        {m.via.length>0&&<div>{t('当前依赖它的记录','Current dependents')} · {m.via.join(', ')}</div>}
        <small>{m.path}</small></details>)}
      {data.unreadable.length>0&&<details><summary>{t('未读取的路径','Unreadable paths')}</summary>{data.unreadable.map(s=><div key={s}>{s}</div>)}</details>}
    </>}
  </div>;
}
