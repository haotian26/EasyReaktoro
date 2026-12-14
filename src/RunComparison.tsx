import type {ResultHistoryEntry} from './result-history';
import {resultMetrics,type ChartSelection} from './ElementProfile';
import {useEffect,useRef,useState} from 'react';
import {open} from '@tauri-apps/plugin-dialog';
import {FolderPlus,X} from 'lucide-react';
import {Modal} from './DatabaseModal';
import {registerMessages,t,useLanguage} from './i18n';
import {ExportData,Plot,numberText,reason,type Sample} from './ResearchChart';
import {simulationCall,simulationError} from './simulation-api';
import './run-comparison.css';

registerMessages({
  '请选择 2 至 6 个不同的结果文件夹。':'Choose 2 to 6 different result folders.',
  '请检查结果文件夹是否完整、可读。':'Check that each result folder is complete and readable.',
  '坐标类型不同，请选择路径或坐标轴一致的结果。':'Choose runs with matching path or diagram axes.',
  '所选轮次或行没有已保存的点。':'There are no saved points in this round or row.',
  '请选择有变化且单位一致的数值输入。':'Choose a numeric input that changed and uses the same units.'
});

type Point=Sample&{controlled?:string;constrained_pair?:boolean;delta:number|null;different_tp:boolean;diagram_x?:number;diagram_y?:number};
type Run={
  id:string;name:string;points:Point[];database?:string;revision?:string;file_revision?:string;program?:string;
  project?:{name:string;conditions?:string;assumptions?:string;limits?:string};runtime?:string;
  activity_model?:string;gas_model?:string;execution?:string;successful:number;total:number;
  species:string[];solutes:string[];elements:string[];changed_species:string[];warnings:string[];
  different_tp:number;
};
type Change={key:string;numeric:boolean;context?:(string|null)[];values:unknown[]};
type Result={runs:Run[];changes:Change[];cycles:number[];diagram:boolean;unit:string};
type Query={paths:string[];cycle:number;metric:string;species?:string;element?:string};
type View='value'|'delta';
const letter=(i:number)=>String.fromCharCode(65+i);
const folder=(s:string)=>s.split(/[\\/]/).filter(Boolean).pop()||s;
const text=(v:unknown)=>v==null?'—':String(v);
const unique=(runs:Run[],key:'species'|'solutes'|'elements')=>Array.from(new Set(runs.flatMap(r=>r[key]))).sort();
function label(c:Change){
  const names:Record<string,string>={
    materials:t('配方','Composition'),inputs:t('投料','Input'),amount:t('数量','Amount'),points:t('位置','Step'),
    schedule:t('条件','Schedule'),parameters:t('参数','Parameter'),temperature_c:'T / °C',pressure_bar:'P / bar',
    value:t('值','Value'),start:t('起始','Start'),path_step:t('路径步长','Step increment'),round_step:t('轮次步长','Round increment'),
    fraction:t('比例','Fraction'),assumptions:t('假设','Assumptions'),project:t('项目','Project'),
    limits:t('限制','Limits'),conditions:t('条件','Conditions'),activity_model:t('活度模型','Activity model')
  };
  const path=c.key.slice(1).split('/').map(p=>/^\d+$/.test(p)?String(+p+1):names[p]||p).filter((s,i,a)=>s!==a[i-1]);
  const extra=c.context?.filter(k=>k&&k!=='amount'&&k!=='fraction').join(' · ');
  return path.join(' › ')+(extra?' · '+extra:'');
}
function Info({result}:{result:Result}){
  const {runs,changes}=result;
  const rows:[string,(r:Run)=>unknown][]=[
    [t('计算名称','Run'),r=>r.name],['ID',r=>r.id],[t('成功点数','Successful points'),r=>r.successful+' / '+r.total],
    [t('数据库','Database'),r=>r.database],['SHA-256 · '+t('记录','Records'),r=>r.revision],
    ['SHA-256 · '+t('数据库文件','Database file'),r=>r.file_revision],[t('计算定义有变化的 species','Changed species definitions'),r=>r.changed_species.join(', ')||'—'],
    ['Reaktoro',r=>r.runtime],[t('计算方式','Execution'),r=>r.execution],['SHA-256 · '+t('程序','Program'),r=>r.program],
    [t('活度模型','Activity model'),r=>r.activity_model],[t('气相模型','Gas model'),r=>r.gas_model],
    [t('项目','Project'),r=>r.project?.name],[t('研究条件','Study conditions'),r=>r.project?.conditions],
    [t('假设','Assumptions'),r=>r.project?.assumptions],[t('限制','Limits'),r=>r.project?.limits]
  ];
  return <details className="rc-info">
    <summary>{t('输入差异','Input differences')} ({changes.length}) · {t('模型假设与数据库版本','Assumptions and database versions')}</summary>
    <div className="research-table"><table>
      <thead><tr><th>{t('字段','Field')}</th>{runs.map((r,i)=><th key={i}>{letter(i)} · {r.name}</th>)}</tr></thead>
      <tbody>
        {changes.map(c=><tr key={c.key}><td title={c.key}>{label(c)}</td>{c.values.map((v,i)=>
          <td key={i} className={i&&v!==c.values[0]?'rc-change':''}>{text(v)}</td>)}</tr>)}
        {rows.map(([title,get])=><tr key={title}><td>{title}</td>{runs.map((r,i)=>
          <td key={i} className={i&&get(r)!==get(runs[0])?'rc-change':''}>{text(get(r))}</td>)}</tr>)}
      </tbody>
    </table></div>
  </details>;
}

function reportWarnings(run:Run){
  const warnings:Record<string,string>={
    database:t('数据库或记录不同','Database or records differ'),unverified:t('缺少数据库校验值','Missing database hashes'),
    runtime:t('运行时版本不同','Different runtime versions'),execution:t('计算方式不同或含自定义代码','Different execution or custom code'),
    controlled:t('包含受约束或由守恒关系确定的值','Includes constrained or conserved values'),
    partial:t('部分点未完成','Incomplete run')
  };
  const notes=run.warnings.map(w=>warnings[w]);
  if(run.different_tp)notes.push(t('实际温压不同','Different T or P')+' × '+run.different_tp);
  const missing=run.points.filter(p=>p.value==null).length;
  if(missing)notes.push(t('无可用值','Unavailable')+' × '+missing);
  if(run.points.some(p=>p.error==='axis'))notes.push(t('坐标不同，未计算差值','Coordinates differ. No difference calculated.'));
  return notes.filter(Boolean).join(' · ');
}

type Props={path:string;onClose:()=>void;initialPaths?:string[];recent?:ResultHistoryEntry[];selection?:ChartSelection};
function Comparison({path,onClose,initialPaths,recent=[],selection}:Props){
  useLanguage();
  const [q,setQ]=useState<Query>({paths:[path],cycle:selection?.cycle||1,metric:selection?.metric||'',species:selection?.species,element:selection?.element});
  const [result,setResult]=useState<Result>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [view,setView]=useState<View>('value'),[page,setPage]=useState(0);
  const sequence=useRef(0);
  useEffect(()=>{
    if(initialPaths&&initialPaths.length>1)void load({...q,paths:initialPaths});
    return ()=>{sequence.current++;};
  },[]);
  const runs=result?.runs||[];
  const species=unique(runs,'species'),solutes=unique(runs,'solutes'),elements=unique(runs,'elements');
  const metrics=resultMetrics();
  const available=recent.filter(e=>e.kind!=='workspace'&&e.completed!==0&&!q.paths.includes(e.path));
  const load=async(next:Query,display:View=view)=>{
    const id=++sequence.current;
    setBusy(true);setError('');
    try{
      const output=next.paths.length>1?await simulationCall<Result>('compare_runs',{...next,metric:next.metric||'temperature_c'}):undefined;
      if(id!==sequence.current)return;
      setResult(output);setQ(next);setPage(0);setView(display);
    }catch(e){if(id===sequence.current)setError(simulationError(e));}
    finally{if(id===sequence.current)setBusy(false);}
  };
  const choose=async()=>{
    try{
      const paths=await open({multiple:true,directory:true,title:t('选择结果文件夹','Select result folders')});
      if(!paths?.length)return;
      const next=[...q.paths,...paths];
      if(next.length>6||new Set(next).size!==next.length){
        setError(t('请添加不同的结果文件夹，含基准在内最多 6 个。','Choose different folders, up to six including the baseline.'));return;
      }
      await load({...q,paths:next});
    }catch(e){setError(simulationError(e));}
  };
  const remove=(index:number)=>{
    const paths=q.paths.filter((_,i)=>i!==index);
    const remaining=runs.filter((_,i)=>i!==index);
    const keep=remaining.some(r=>q.species?r.species.includes(q.species):q.element?r.elements.includes(q.element):true);
    void load({paths,cycle:paths.length===1?selection?.cycle||1:remaining.some(r=>r.points.some(p=>p.temperature_c!=null))?q.cycle:1,
      metric:keep?q.metric:'',species:keep?q.species:undefined,element:keep?q.element:undefined},'value');
  };
  const options=(metric:string)=>metrics[metric]?.[2]==='element'?elements:metric==='molality'?solutes:species;
  const selectMetric=(metric:string)=>{
    const key=metrics[metric]?.[2],names=options(metric);
    const target=key&&names.includes(q[key]||'')?q[key]:names[0];
    void load({...q,metric,species:key==='species'?target:undefined,element:key==='element'?target:undefined});
  };
  const [caption,unit,kind]=metrics[q.metric]||['',''];
  const title=[q.species||q.element,caption+(unit&&unit!=='1'?' / '+unit:'')].filter(Boolean).join(' · ');
  const axis=result?.diagram?t('列','Column'):t('路径位置','Step');
  const cycleTitle=result?.diagram?t('行','Row'):t('轮次','Round');
  const lines=runs.flatMap((r,i)=>i||view==='value'?[{
    id:String(i),name:letter(i)+' · '+folder(q.paths[i]),reaction:'',
    points:r.points.map(p=>({...p,value:p[view]}))
  }]:[]);
  const csv:unknown[][]=[['run','folder','job_id','database','revision','metric','species','element','unit','round_or_row','step_or_column',
    'T_C','P_bar','grid_x','grid_y','value','delta_vs_A','different_tp','control_reason','constrained_pair','error','warnings']];
  runs.forEach((r,i)=>r.points.forEach(p=>csv.push([letter(i),folder(q.paths[i]),r.id,r.database,r.revision,q.metric,q.species,q.element,
    result?.unit,q.cycle,p.x,p.temperature_c,p.pressure_bar,p.diagram_x,p.diagram_y,p.value,p.delta,
    p.different_tp,p.controlled,p.constrained_pair,p.error,r.warnings.join('|')])));
  const pages=Math.ceil((runs[0]?.points.length||0)/50);
  return <Modal wide onClose={onClose} title={t('比较模拟结果','Compare runs')}>
    <div className="research-panel run-comparison">
      <div className="research-actions rc-top">
        <strong>{t('结果文件夹','Result folders')} · {q.paths.length} / 6</strong>
        <span className="research-spacer"/>
        {!!available.length&&q.paths.length<6&&<select className="rc-recent" aria-label={t('最近的结果','Recent results')} value="" disabled={busy}
          onChange={e=>{if(e.target.value)void load({...q,paths:[...q.paths,e.target.value]});}}>
          <option value="">{t('从历史记录添加…','Add from history…')}</option>
          {available.map(r=><option key={r.path} value={r.path}>{r.name} · {folder(r.path)}</option>)}</select>}
        <button className="secondary" disabled={busy||q.paths.length>=6} onClick={choose}>
          <FolderPlus size={15}/>{t('添加结果','Add results')}</button>
      </div>
      <div className="rc-folders">{q.paths.map((p,i)=><div key={p} title={p}>
        <b>{letter(i)}{!i?' · '+t('基准','Baseline'):''}</b><span>{folder(p)}</span>
        {!!i&&<button disabled={busy} aria-label={t('移除','Remove')+' '+letter(i)} onClick={()=>remove(i)}><X size={15}/></button>}
      </div>)}</div>
      {error&&<div role="alert" className="inline-error">{error}</div>}
      {busy&&<small role="status">{t('读取已保存的计算点…','Reading saved points…')}</small>}
      {!result&&!busy&&<div className="rc-intro">
        <strong>{t('添加另一次模拟，与当前结果叠加比较','Add another run to compare it with the current result')}</strong>
        <span>{t('可从历史记录添加，或选择含 run.json 的结果文件夹。','Add a recent run or select a folder containing run.json.')}</span>
      </div>}
      {result&&<>
        <Info result={result}/>
        <fieldset disabled={busy} className="rc-fields">
          {result.cycles.length>1&&<label>{cycleTitle}<select value={q.cycle} onChange={e=>load({...q,cycle:+e.target.value})}>
            {result.cycles.map(c=><option key={c}>{c}</option>)}</select></label>}
          <label>{t('指标','Quantity')}<select value={q.metric} onChange={e=>selectMetric(e.target.value)}>
            <option value="">{t('选择指标…','Select a quantity…')}</option>
            {([undefined,'species','element'] as const).map(k=><optgroup key={k||'system'} label={k==='element'?t('元素','Element'):k?'Species':t('体系','System')}>
              {Object.entries(metrics).filter(([,v])=>v[2]===k).map(([id,[name,u]])=>
                <option value={id} key={id} disabled={!!k&&!options(id).length}>{name+(u&&u!=='1'?' / '+u:'')}</option>)}
            </optgroup>)}</select></label>
          {kind&&<label>{kind==='species'?'Species':t('元素','Element')}<select value={q[kind]} onChange={e=>load({...q,[kind]:e.target.value})}>
            {options(q.metric).map(n=><option key={n}>{n}</option>)}</select></label>}
          {q.metric&&<label>{t('显示','View')}<select value={view} onChange={e=>setView(e.target.value as View)}>
            <option value="value">{t('曲线叠加','Overlay')}</option>
            <option value="delta">{t('与基准之差','Difference from A')}</option>
          </select></label>}
        </fieldset>
        {q.metric&&<>
          {runs.map((r,i)=>{
            const note=reportWarnings(r);
            return note?<div key={i} className="rc-notice"><b>{letter(i)}</b> {note}</div>:null;
          })}
          <Plot key={JSON.stringify([q,view])} lines={lines} pairs={[]} xTitle={axis}
            yTitle={view==='delta'?'Δ '+title:title}
            subtitle={cycleTitle+' '+q.cycle} filename={'runs-'+q.metric+'-'+view}/>
          <div className="research-actions">
            <small>{t('按位置配对，缺失点不插值。','Paired by position without interpolation.')}</small>
            <span className="research-spacer"/>
            <ExportData rows={csv} filename={'runs-'+q.metric}/>
          </div>
          <details><summary>{t('逐点对照','Point comparison')}</summary>
          {pages>1&&<div className="research-actions"><button className="secondary" disabled={!page} onClick={()=>setPage(page-1)}>‹</button>{page+1} / {pages}
              <button className="secondary" disabled={page+1===pages} onClick={()=>setPage(page+1)}>›</button></div>}
          <div className="research-table" key={page}><table><thead><tr><th>{axis}</th><th>{t('结果','Run')}</th><th>T / °C</th><th>P / bar</th>
            {result.diagram&&<><th>X</th><th>Y</th></>}<th>{t('数值','Value')}</th><th>ΔY</th><th>{t('说明','Notes')}</th>
          </tr></thead><tbody>{runs[0].points.slice(page*50,(page+1)*50).flatMap(({x})=>runs.map((r,i)=>{
            const p=r.points[x-1];
            return <tr key={x+'-'+i}><td>{x}</td><td>{letter(i)}</td><td>{numberText(p.temperature_c)}</td><td>{numberText(p.pressure_bar)}</td>
              {result.diagram&&<><td>{numberText(p.diagram_x)}</td><td>{numberText(p.diagram_y)}</td></>}
              <td>{numberText(p.value)}</td><td>{i?numberText(p.delta):'—'}</td>
              <td>{p.error==='axis'?t('坐标不一致','Different coordinates'):p.error?reason(p.error):p.controlled==='balance'?t('由守恒关系确定','Material balance'):p.controlled?t('受约束','Constrained'):p.constrained_pair?t('基准受约束','Constrained baseline'):p.different_tp?t('温压不同','T or P differs'):''}</td></tr>;
          }))}</tbody></table></div></details>
        </>}
      </>}
    </div>
  </Modal>;
}
export function RunComparison(props:Props){
  return <Comparison key={props.path} {...props}/>;
}
