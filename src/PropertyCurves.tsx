import {useEffect,useRef,useState} from 'react';
import {t} from './i18n';
import {readTrialTP,type TrialTP} from './database-reading';
import {simulationCall,simulationError} from './simulation-api';
import {ExportData,Plot,Residuals,RowInput,parseRows,reason,type Compared,type Series} from './ResearchChart';

const fields={
  G0:['G°','J/mol'],H0:['H°','J/mol'],S0:['S°','J/mol/K'],Cp0:['Cp°','J/mol/K'],V0:['V°','m³/mol'],logK:['log₁₀ K','1']
};
type Key=keyof typeof fields;
type Result=Compared&{series:Series[];target:number|null;reaction_comparison?:string};
type Props={handleId:string;selected:{id:string;name:string}[];initial:TrialTP};
export function PropertyCurves({handleId,selected,initial}:Props){
  const tp=readTrialTP(initial);
  const tc=String(+(tp.temperatureK-273.15).toPrecision(13)),bar=String(+(tp.pressurePa/1e5).toPrecision(13));
  const [property,setProperty]=useState<Key>('G0'),[temperature,setTemperature]=useState(true);
  const [ranges,setRanges]=useState([
    {start:tc,stop:tc==='300'?'25':'300',fixed:bar},
    {start:bar,stop:bar==='1000'?'1':'1000',fixed:tc}
  ]);
  const [count,setCount]=useState('31'),[target,setTarget]=useState(selected.length>1?-1:0),[compare,setCompare]=useState(false);
  const [data,setData]=useState<Record<string,string>>({});
  const [result,setResult]=useState<Result>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [focus,setFocus]=useState(0);
  const sequence=useRef(0);
  const axis=temperature?'temperature_c':'pressure_bar',range=ranges[temperature?0:1];
  const inputKey=JSON.stringify([axis,property,target,range.fixed]);
  const text=data[inputKey]||'';
  const xTitle=temperature?'T / °C':'P / bar',yTitle=property==='logK'?fields[property][0]:fields[property].join(' / ');
  const reset=()=>{sequence.current++;setError('');setResult(undefined);setBusy(false);};
  const calculate=async()=>{
    reset();const id=sequence.current;setBusy(true);
    try{
      if(![range.start,range.stop,range.fixed,count].every(x=>x.trim()&&Number.isFinite(Number(x))))
        throw new Error(t('请填全起止值、固定条件和点数。','Enter the range, fixed condition and point count.'));
      if(compare&&target<0)throw new Error(t('请选择实测数据对应的记录。','Select the species for these measurements.'));
      const observations=compare?parseRows(text,2):[];
      if(compare&&!observations.length)throw new Error(t('请先输入实测数据。','Enter measurements first.'));
      const output=await simulationCall<Result>('property_curve',{handle_id:handleId,property,axis,
        names:selected.map(s=>s.name),ids:selected.map(s=>s.id),count:+count,start:+range.start,stop:+range.stop,
        fixed:+range.fixed,observations,target:compare?target:null});
      if(id===sequence.current){
        setFocus(output.target??Math.max(0,output.series.findIndex(s=>s.points.some(p=>p.value!=null))));setResult(output);
        if(observations.length)requestAnimationFrame(()=>{if(id===sequence.current)document.querySelector('.research-curves .research-plot')?.scrollIntoView?.({block:'nearest'});});
      }
    }catch(e){if(id===sequence.current)setError(simulationError(e));}
    finally{if(id===sequence.current)setBusy(false);}
  };
  const identity=JSON.stringify([handleId,selected.map(s=>[s.id,s.name])]);
  useEffect(()=>{void calculate();return ()=>{sequence.current++;};},[identity]);
  const reasons:Record<string,string>={
    invalid:t('形成反应缺失或未通过守恒检查','Missing or unbalanced formation reaction'),
    product:t('产物的组成、电荷或相态不同','Different product composition, charge or phase'),
    reaction:t('参与反应的 species、方向或计量系数不同','Different reactants, direction or coefficients'),
    reference:t('记录采用的参考态或反应约定不同','Different reference states or reaction conventions')
  };
  const warning=result?.reaction_comparison&&reasons[result.reaction_comparison];
  const separate=!!warning&&selected.length>1;
  const showPairs=!separate||result?.target===focus;
  const rows:unknown[][]=[['species','record_id','property','unit','temperature_C','pressure_bar','calculated','observed','calculated_minus_observed','method','error','formation_reaction','reaction_comparison']];
  result?.series.forEach((s,i)=>{
    const base=[s.name,s.id,property,result.unit];
    s.points.forEach(p=>rows.push([...base,p.temperature_c,p.pressure_bar,p.value,null,null,p.method,p.error,s.reaction,result.reaction_comparison]));
    if(i===result.target)result.comparisons.forEach(p=>rows.push([...base,p.temperature_c,p.pressure_bar,p.predicted,p.observed,p.residual,p.method,p.error,s.reaction,result.reaction_comparison]));
  });
  return <div className="research-panel research-curves">
    <div className="research-fields">
      <label>{t('标准性质','Property')}<select value={property} onChange={e=>{reset();setProperty(e.target.value as Key);}}>
        {Object.entries(fields).map(([key,[symbol]])=><option key={key} value={key}>{key==='logK'?t('形成反应 log K','Formation log K'):symbol}</option>)}</select></label>
      <label>{t('横轴','X axis')}<select value={axis} onChange={e=>{reset();setTemperature(e.target.value==='temperature_c');}}>
        <option value="temperature_c">T / °C</option><option value="pressure_bar">P / bar</option></select></label>
      {(['start','stop','fixed'] as const).map((field,i)=><label key={field}>{[t('起点','Start'),t('终点','End'),temperature?t('固定 P / bar','Fixed P / bar'):t('固定 T / °C','Fixed T / °C')][i]}
        <input type="number" step="any" value={range[field]} onChange={e=>{reset();setRanges(ranges.map(r=>r===range?{...r,[field]:e.target.value}:r));}}/></label>)}
      <label>{t('点数','Points')}<input type="number" min={2} max={201} value={count} onChange={e=>{reset();setCount(e.target.value);}}/></label>
    </div>
    <div className="research-actions">
      <label><input type="checkbox" checked={compare} onChange={e=>{reset();setCompare(e.target.checked);}}/>{t('叠加实测值','Add measurements')}</label>
      {compare&&selected.length>1&&<select value={target} aria-label={t('实测对象','Measured species')} onChange={e=>{reset();setTarget(+e.target.value);}}>
        <option value={-1}>{t('选择实测对象…','Select measured species…')}</option>
        {selected.map((s,i)=><option value={i} key={s.id}>{s.name}</option>)}</select>}
      <span className="research-spacer"/>
      {result&&<ExportData rows={rows} filename={'properties-'+property}/>}
      <button className="primary" disabled={busy||(compare&&target<0)} onClick={calculate}>{busy?t('正在计算…','Calculating…'):t('计算曲线','Calculate curves')}</button>
    </div>
    {compare&&target>=0&&<RowInput mode="curve" axis={axis} fixed={+range.fixed} metric={property} unit={fields[property][1]} recordId={selected[target]?.id} species={selected[target]?.name} contextKey={inputKey} label={xTitle+'  ·  '+yTitle} hint={t('横轴值，实测值','X value, measured value')} text={text} change={v=>{reset();setData({...data,[inputKey]:v});}}/>}
    {error&&<div className="inline-error" role="alert">{error}</div>}
    {result&&<>
      {separate&&<div className="research-actions"><span className="research-warning">{warning} · {t('逐条查看','Shown separately')}</span>
        <select aria-label={t('查看记录','View record')} value={focus} onChange={e=>setFocus(+e.target.value)}>
          {result.series.map((s,i)=><option key={s.id} value={i}>{s.name}</option>)}</select></div>}
      {result.reaction_comparison==='aligned'&&<small>{t('已记录的反应与参考态约定一致。请确认产物代表同一化学形态。','Recorded reactions and reference conventions match. Check that the products represent the same chemical form.')}</small>}
      <Plot key={JSON.stringify([identity,property,focus])} lines={separate?[result.series[focus]]:result.series} pairs={showPairs?result.comparisons:[]} xTitle={xTitle} yTitle={yTitle}
        filename={'properties-'+property} subtitle={(temperature?'P = '+range.fixed+' bar':'T = '+range.fixed+' °C')+(compare&&showPairs?' · '+t('实测 ','Measured ')+selected[target].name:'')}/>
      {!showPairs&&<small>{t('实测值只叠加在所选的实测对象上。','Measurements appear only with their assigned species.')}</small>}
      {result.series.map(s=>{
        const gaps=s.points.filter(p=>p.error);
        return <div key={s.id} className="research-notes">
          {s.reaction&&<div>{s.reaction}</div>}
          {gaps.length>0&&<details className="research-warning"><summary>{s.name} · {gaps.length} / {count} {t('点不可用','points unavailable')} · {reason(gaps[0].error!)}</summary>
            {gaps.map(p=><div key={p.x}>{+p.x.toPrecision(8)} {temperature?'°C':'bar'} · {reason(p.error!)}</div>)}</details>}
        </div>;
      })}
      {property==='S0'&&result.series.some(s=>s.points.some(p=>p.method&&p.method!=='model'))&&
        <small>{t('未直接提供的 S° 由 −(∂G°/∂T)ₚ 估算。CSV 标明差分方法。','Where S° is unavailable, it is estimated from −(∂G°/∂T)ₚ. The CSV lists the difference scheme.')}</small>}
      {compare&&showPairs&&<Residuals result={result} mode="curve"/>}
    </>}
  </div>;
}
