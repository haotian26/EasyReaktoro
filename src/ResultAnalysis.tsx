import {useEffect,useRef,useState} from 'react';
import {resultMetrics,type ChartSelection,type Overlay} from './ElementProfile';
import {Modal} from './DatabaseModal';
import {t} from './i18n';
import {simulationCall,simulationError} from './simulation-api';
import {ExportData,Plot,Residuals,RowInput,numberText,parseRows,type Compared} from './ResearchChart';
import type {StudyProject} from './simulation-types';

type Info={elements?:string[];cycles?:number[];project?:StudyProject;species:string[];solutes:string[];dependencies?:string[];database?:string;dirty:boolean;revision?:string;
  runtime?:string;activity_model?:string;gas_model?:string;execution?:string;diagram:boolean;total:number;successful:number;
  failed:number;remaining:number;temperature_c?:number[];pressure_bar?:number[];max_balance?:number;balance_count:number;versions:Record<string,string>};
type Mode='position'|'conditions';
function interval(bounds?:number[]){
  if(!bounds)return '—';
  return [...new Set(bounds)].map(numberText).join(' – ');
}
function RunInfo({info:i}:{info:Info}){
  const project=i.project;
  return <div className="research-summary">
    <div className="research-stats">
      <strong>{i.successful} / {i.total} {t('点成功','successful')}</strong>
      {!!i.failed&&<span className="research-warning">{t('失败','Failed')} {i.failed}</span>}
      {!!i.remaining&&<span className="research-warning">{t('未保存','Unrecorded')} {i.remaining}</span>}
      <span>{interval(i.temperature_c)} °C</span><span>{interval(i.pressure_bar)} bar</span>
      <span>{i.balance_count>0?<>{t('最大组分守恒误差','Max. component imbalance')} {numberText(i.max_balance)} mol · {i.balance_count} {t("点","points")}</>:t('无守恒记录','No balance records')}</span>
    </div>
    <details><summary>{[project?.name,i.database,i.activity_model==='nacl_edh'?'NaCl EDH':i.activity_model,'Reaktoro '+(i.runtime||'—')].filter(Boolean).join(' · ')}</summary>
      <dl>{[
        [t('实验条件','Conditions'),project?.conditions],[t('假设','Assumptions'),project?.assumptions],[t('限制','Limitations'),project?.limits],
        [t('数据库修订','Database revision'),(i.dirty?t('含未保存编辑 · ','Unsaved changes · '):'')+(i.revision||'—')],
        [t('计算方式','Execution'),i.execution],[t('气相模型','Gas model'),i.gas_model],
        [t('版本','Versions'),Object.entries(i.versions||{}).map(([k,v])=>k+' '+v).join(' · ')],
        ['Species',i.species.join(' · ')],[t('其他依赖','Other dependencies'),i.dependencies?.join(' · ')||'—']
      ].map(([label,value])=>value?<div key={label}><dt>{label}</dt><dd>{value}</dd></div>:null)}</dl>
    </details>
  </div>;
}
export function ResultAnalysis({jobId,onClose,selection,onPlot}:{jobId:string;onClose:()=>void;selection?:ChartSelection;onPlot?:(series:Overlay)=>void}){
  const [info,setInfo]=useState<Info>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [by,setBy]=useState<Mode>('conditions'),[metric,setMetric]=useState(''),[name,setName]=useState('');
  const [inputs,setInputs]=useState<Record<string,string>>({}),[result,setResult]=useState<Compared>();
  const seq=useRef(0);
  const metrics=resultMetrics();
  const needsSpecies=metrics[metric]?.[2]==='species',species=needsSpecies?name:null;
  const needsElement=metrics[metric]?.[2]==='element',element=needsElement?name:undefined;
  const available=needsElement?info?.elements:metric==='molality'?info?.solutes:info?.species;
  const key=JSON.stringify([by,metric,species,element]),text=inputs[key]||'';
  const unit=metrics[metric]?.[1],title=metric?(name?name+" · ":"")+metrics[metric][0]+(unit!=='1'?' / '+unit:''):'';
  const labels=info?.diagram?t('行，列','Row, column'):t('轮次，位置','Round, step');
  const positions=by==='position';
  const invalidate=()=>{seq.current++;setBusy(false);setResult(undefined);setError('');};
  useEffect(()=>{
    const id=++seq.current;
    simulationCall<Info>('run_information',{job_id:jobId}).then(i=>{
      if(id!==seq.current)return;
      setInfo(i);
      if(i.diagram||(i.cycles?.length??0)>1)setBy('position');
      if(!selection?.metric)return;
      const {metric,species,element}=selection;
      const list=metric==='molality'?i.solutes:i.species;
      if((element&&!i.elements?.includes(element))||(species&&!list.includes(species)))return;
      setMetric(metric);setName(element||species||'');
    })
      .catch(e=>{if(id===seq.current)setError(simulationError(e));});
    return ()=>{seq.current++;};
  },[jobId]);
  const compare=async()=>{
    invalidate();const id=seq.current;setBusy(true);
    try{
      const response=await simulationCall<Compared>('compare_observations',{job_id:jobId,metric,by,species,...(element?{element}:{}),rows:parseRows(text,3)});
      if(seq.current===id){
        setResult(response);
        requestAnimationFrame(()=>{if(seq.current===id)document.querySelector('.research-comparison')?.scrollIntoView?.({block:'nearest'});});
      }
    }catch(e){if(seq.current===id)setError(simulationError(e));}
    finally{if(seq.current===id)setBusy(false);}
  };
  const rows:unknown[][]=[['job_id','database_revision','project','metric','unit','species','match_by','input_1','input_2','round_or_row','step_or_column','temperature_C','pressure_bar','observed','calculated','calculated_minus_observed','error','matches','element','controlled','control_reason','coordinate_kind']];
  result?.comparisons.forEach(p=>rows.push([jobId,info?.revision,info?.project?.name,metric,result.unit,species,by,p.a,p.b,p.pass,p.step,p.temperature_c,p.pressure_bar,p.observed,p.predicted,p.residual,p.error,p.candidates,element,p.controlled,p.control_reason,info?.diagram?'diagram':'path']));
  return <Modal wide title={t('添加实测数据','Add measurements')} onClose={onClose}>
    <div className="research-panel research-analysis">
      {!info&&!error&&<p role="status">{t('读取已保存的计算点…','Reading saved points…')}</p>}
      {info&&<>
        {(info.failed>0||info.remaining>0)&&<p className="research-warning">{info.successful} / {info.total} {t('点成功','successful')}</p>}
        <div className="research-fields measurement-fields">
          <label>{t('匹配方式','Match by')}<select value={by} onChange={e=>{invalidate();setBy(e.target.value as Mode);}}>
            <option value="conditions">{t('实际温压','Actual T and P')}</option><option value="position">{labels}</option></select></label>
          <label>{t('实测指标','Measured quantity')}<select value={metric} onChange={e=>{invalidate();setMetric(e.target.value);setName('');}}>
            <option value="">{t('选择指标…','Select a quantity…')}</option>
            {Object.entries(metrics).filter(([,m])=>m[2]!=='element'||info.elements?.length).map(([k,[name,unit,kind]])=><option key={k} value={k} disabled={k==='molality'&&!info.solutes.length}>
              {(kind==='species'?'Species · ':kind==='element'?t('元素 · ','Element · '):'')+name+(unit==='1'?'':' / '+unit)}</option>)}</select></label>
          {(needsSpecies||needsElement)&&<label>{needsSpecies?'Species':t('元素','Element')}<select value={name} onChange={e=>{invalidate();setName(e.target.value);}}>
            <option value="">{needsSpecies?t('选择 species…','Select species…'):t('选择元素…','Choose an element…')}</option>
            {available?.map(n=><option key={n} value={n}>{n}</option>)}</select></label>}
        </div>
        <small>{positions?t('编号从 1 开始。按整个结果文件夹中的位置匹配。','Numbering starts at 1. Positions refer to the entire run.'):
          t('按所有已保存点的实际温压匹配。遇到重复温压，请按位置匹配。','Matches actual T and P across the entire run. Use positions for repeated conditions.')}</small>
        {metric&&(!(needsSpecies||needsElement)||name)&&<>
          <RowInput mode={by} diagram={info.diagram} metric={metric} element={element} species={species??undefined} unit={unit} contextKey={key} label={(positions?labels:'T / °C, P / bar')+', '+title} hint={(positions?labels:'T, P')+', '+t('实测值','observed value')} text={text} change={v=>{invalidate();setInputs({...inputs,[key]:v});}}/>
          <div className="research-actions"><span className="research-spacer"/>
            {onPlot&&!!result?.statistics.matched&&<button className="secondary" onClick={()=>{
              const points=result.comparisons.flatMap(r=>!r.error&&r.predicted!=null&&r.pass!=null&&r.step!=null?
                [{pass:r.pass,step:r.step,observed:r.observed,controlled:r.controlled}]:[]);
              if(points.length)onPlot({metric,species:species??undefined,element,points});
            }}>{t('叠加到主图','Show on chart')}</button>}
            {result&&<ExportData rows={rows} filename={'comparison-'+metric}/>}
            <button className="primary" disabled={!text.trim()||busy} onClick={compare}>{busy?t('正在匹配…','Matching…'):t('对照','Compare')}</button>
          </div>
        </>}
      </>}
      {error&&<div role="alert" className="inline-error">{error}</div>}
      {result&&<div className={'research-comparison'+(result.statistics.matched?' with-plot':'')}>
        {result.statistics.matched>0&&<Plot pairs={result.comparisons} scatter filename={'comparison-'+metric} subtitle={[name,info?.project?.name,info?.database].filter(Boolean).join(' · ')} xTitle={t('实测','Observed')+' · '+title} yTitle={t('计算','Calculated')+' · '+title}/>}
        <Residuals result={result} mode={by} diagram={info?.diagram}/>
      </div>}
      {info&&<details className="analysis-source"><summary>{t('计算信息','Run information')}</summary><RunInfo info={info}/></details>}
    </div>
  </Modal>;
}
