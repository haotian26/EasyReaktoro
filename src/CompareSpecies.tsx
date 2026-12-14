import {Fragment,useEffect,useRef,useState,type ReactNode} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {Activity} from 'lucide-react';
import {PropertyCurves} from './PropertyCurves';
import {Modal} from './DatabaseModal';
import {ChemicalFormula} from './chemistry';
import {t,useLanguage} from './i18n';
import {translateModelMessage} from './i18n-models';
import {userMessage} from './user-messages';
import {modelLabel,stateLabel,thermoNames,ReferenceList,sourceText} from './species-labels';
import {TrialConditions,readTrialTP,ReadableNumber,readingNumber,type TrialTP} from './database-reading';
import {family,type SpeciesKey} from './species-library';

type RecordData=Record<string,any>;
type Column={item:SpeciesKey;data?:RecordData;error?:string};
type Eval={properties?:Record<string,number|null>;units?:Record<string,string>;error?:string};
const missing='—';
const modelName=(d:RecordData)=>modelLabel((d.model?.native_type==='Reaktoro native'&&d.model_definition?.label)||d.model?.native_type||d.model?.type||'');
export function parameterRows(data:RecordData){
  const rows=new Map<string,{label:string;unit:string;value:string|number;model:string}>();
  const model=(data.model?.native_type==='Reaktoro native'&&data.model_definition?.label)||data.model?.native_type||data.model?.type||'';
  const visit=(value:unknown,path:string[])=>{
    if(value==null)return;
    if(Array.isArray(value)){
      value.forEach((v,i)=>visit(v,!path.length&&value.length===1?path:[...path,String(i+1)]));return;
    }
    if(typeof value==='object'){
      Object.entries(value).forEach(([key,v])=>visit(v,[...path,key]));return;
    }
    if(value===0&&path.at(-1)==='Tmax'&&(path.includes('HKF')||model==='HKF'))return;
    const name=path.join(' / ');
    const def=data.model_definition?.parameters?.find((p:any)=>p.name===name);
    const unit=def?.unit||data.model?.units?.[name]||'';
    const label=def?.label?translateModelMessage(def.label):name;
    // Compare coefficients only within a model family and a declared unit.
    const key=JSON.stringify([data.model?.type,model,data.model?.kind,name,unit]);
    rows.set(key,{label,unit,model:modelLabel(model,true),value:typeof value==='number'?value:String(value)});
  };
  visit(data.model_parameters||data.model?.parameters,[]);
  return rows;
}

export function reactionText(d:RecordData){
  const terms:[string,number][]=Object.entries(d.reaction?.reactants||{});
  const extra=d.model?.auxiliary_reactants?.length?d.model.auxiliary_reactants:d.reaction?.external_reactants||[];
  for(const x of extra)terms.push([x.name+' *',x.coefficient]);
  if(!terms.length)return d.reaction?.equation||missing;
  const side=(sign:number)=>terms.filter(([,v])=>v*sign>0).map(([n,v])=>(Math.abs(v)===1?'':Math.abs(v)+' ')+n);
  return side(1).join(' + ')+' → '+[d.name,...side(-1)].join(' + ');
}

function range(data:RecordData,temperature:boolean){
  const r=data.valid_tp?.[temperature?'temperature_K':'pressure_Pa'];
  if(!Array.isArray(r)||r.length!==2)return t('未注明','Not specified');
  return r.map(v=>readingNumber(temperature?v-273.15:v/1e5)).join(' – ')+(temperature?' °C':' bar');
}
function names(list:string[]|undefined){
  if(!list)return missing;
  if(!list.length)return t('无','None');
  if(list.length<=4)return list.join(' · ');
  return <details><summary>{list.length} species</summary>{list.map(n=><div key={n}>{n}</div>)}</details>;
}
export function CompareSpecies({handleId,selected,initial,onClose}:{
  handleId:string;selected:SpeciesKey[];initial:TrialTP;onClose:()=>void;
}){
  useLanguage();
  const [showCurves,setShowCurves]=useState(false);
  const [columns,setColumns]=useState<Column[]>([]);
  const [view,setView]=useState<'general'|'model'|'references'|'values'|'curves'>('general');
  const [different,setDifferent]=useState(false);
  const [tp,setTP]=useState(initial);
  const [values,setValues]=useState<Eval[]>([]);
  const [running,setRunning]=useState(false);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const sequence=useRef(0);
  const key=JSON.stringify(selected.map(s=>[s.id,s.name]));
  useEffect(()=>{
    let active=true;
    setColumns([]);setValues([]);setRunning(false);setError('');
    Promise.all(selected.map(async item=>{
      try{
        const data=await invoke<RecordData>('species_details',{handleId,name:item.name,speciesId:item.id});
        if(data.id!==item.id||data.name!==item.name)throw new Error(t('记录已改变，请重新选择。','Record changed. Select it again.'));
        return {item,data};
      }catch(e){return {item,error:userMessage(e)};}
    })).then(items=>{if(active)setColumns(items);});
    return ()=>{active=false;sequence.current++;};
  },[handleId,key,retry]);
  const evaluate=async()=>{
    const {temperatureK,pressurePa}=readTrialTP(tp);
    const token=++sequence.current;
    setError('');setValues([]);
    if(!Number.isFinite(temperatureK)||temperatureK<=0||!Number.isFinite(pressurePa)||pressurePa<=0){
      setError(t('温度必须高于绝对零度，压力必须大于 0。','Enter a temperature above absolute zero and a positive pressure.'));return;
    }
    setRunning(true);
    const results=await Promise.all(columns.map(async({item,data,error})=>{
      if(!data||error)return {error:error||missing};
      if(item.disabled)return {error:t('草稿不可计算','Draft excluded')};
      const valid=data.valid_tp||{};
      for(const [key,n] of [['temperature_K',temperatureK],['pressure_Pa',pressurePa]] as const){
        const r=valid[key];
        if(r&&(n<r[0]||n>r[1]))return {error:t('超出适用范围 ','Outside stated range ')+range(data,key==='temperature_K')};
      }
      try{
        const result=await invoke<Eval>('species_evaluate',{handleId,name:item.name,speciesId:item.id,temperatureK,pressurePa});
        if(!Number.isFinite(result.properties?.G0))throw new Error(t('未返回有效的 G°。','No finite G° returned.'));
        return result;
      }catch(e){return {error:userMessage(e)};}
    }));
    if(token===sequence.current){setValues(results);setRunning(false);}
  };
  const row=(label:string,get:(d:RecordData,i:number)=>ReactNode,id=label)=>
    <tr key={id}><th scope="row">{label}</th>{columns.map(({data,item},i)=><td key={item.id}>{data?get(data,i)??missing:missing}</td>)}</tr>;
  const parameters=columns.map(c=>parameterRows(c.data||{}));
  const allKeys=[...new Set(parameters.flatMap(m=>[...m.keys()]))];
  const keys=allKeys.filter(k=>!different||new Set(parameters.map(p=>p.get(k)?.value)).size>1);
  const matching=selected.every(s=>family(s)===family(selected[0]));
  const sharedModel=new Set(columns.map(c=>modelName(c.data||{}))).size===1;
  const fields=['G0','H0','S0','Cp0','V0','VT0','VP0','logK','reaction_G0'];
  const hasErrors=columns.some(c=>c.error);
  const views=[
    ['general',t('基本信息','Overview')],['model',t('模型参数','Parameters')],
    ['references',t('来源与文献','Sources')],['values',t('同温压试算','Properties at T, P')],['curves',t('性质曲线','Curves')]
  ] as const;
  return <Modal title={t('对比 species','Compare species')+' · '+selected.length} wide onClose={onClose}>
    <section className="species-compare">
      <div className="compare-options">
        {views.map(([key,label])=><button key={key} aria-pressed={view===key} onClick={()=>{if(key==='curves')setShowCurves(true);setView(key);}}>{label}</button>)}
        {view==='model'&&<label><input type="checkbox" checked={different} onChange={e=>setDifferent(e.target.checked)}/>{t('只看差异','Differences only')}</label>}
      </div>
      {showCurves&&<div className="property-tab" hidden={view!=='curves'}><PropertyCurves key={key} handleId={handleId} initial={tp} selected={selected}/></div>}
      {view==='curves'?null:!columns.length?<p role="status">{t('正在读取记录…','Loading records…')}</p>:<>
        {hasErrors&&<button className="secondary" onClick={()=>setRetry(n=>n+1)}>{t('重新读取','Reload records')}</button>}
        {view==='values'&&<div className="compare-trial">
          <TrialConditions value={tp} onChange={next=>{sequence.current++;setTP(next);setValues([]);setError('');setRunning(false);}}/>
          <button className="primary" onClick={evaluate} disabled={running}><Activity size={15}/>{running?t('计算中…','Calculating…'):t('计算性质','Calculate')}</button>
          {error&&<p role="alert">{error}</p>}
        </div>}
        {view==='values'?<p className="compare-note">{matching?t('化学式、相态、电荷相同。请核对标准态和反应基准后解释差异。','Formula, phase and charge match. Check standard states and reaction bases before interpreting differences.'):
          t('化学式、相态或电荷不同。各列为独立计算值。','Formula, phase or charge differs. Each column is an independent calculation.')}</p>
        :view==='model'&&!sharedModel?<p className="compare-note">{t('不同模型的参数分行列出。可在“同温压试算”中比较标准态性质。','Parameters are grouped by model. Compare standard properties under Properties at T, P.')}</p>:null}
        <div className="compare-scroll" key={view}>
          <table style={{minWidth:155+columns.length*218}}>
            <thead><tr><th scope="col">{t('项目','Field')}</th>{columns.map(c=><th scope="col" key={c.item.id}>{c.item.name}
              {c.error&&<p role="alert">{c.error}</p>}</th>)}</tr></thead>
            <tbody>
              {row(t('模型','Model'),modelName)}
              {view==='general'&&<>
                {row(t('化学式','Formula'),d=><ChemicalFormula value={d.formula}/>)}
                {row(t('相态','Phase'),d=>stateLabel(d.state))}
                {row(t('电荷','Charge'),d=>d.charge)}
                {row(t('温度范围','Temperature range'),d=>range(d,true))}
                {row(t('压力范围','Pressure range'),d=>range(d,false))}
                {row(t('离子尺寸 aᵢ (Å)','Ion size aᵢ (Å)'),d=>d.activity_parameters?.ion_size_angstrom)}
                {row(t('形成反应','Formation reaction'),d=><>{reactionText(d)}{!!(d.model?.auxiliary_reactants?.length||d.reaction?.external_reactants?.length)&&<small>* {t('外部参考','External reference')}</small>}</>)}
                {row(t('直接依赖','Direct dependencies'),d=>names(d.links?.requires?.direct??d.dependencies))}
                {row(t('间接依赖','Indirect dependencies'),d=>names(d.links?.requires?.indirect))}
                {row(t('直接被引用','Used directly by'),d=>names(d.links?.used_by?.direct))}
                {row(t('间接被引用','Used indirectly by'),d=>names(d.links?.used_by?.indirect))}
              </>}
              {view==='references'&&<>
                {row(t('来源','Source'),d=>sourceText(d.provenance)||missing)}
                {row(t('参考文献','References'),d=><ReferenceList references={d.display_references??d.references}/>)}
              </>}
              {view==='model'&&<>
                {keys.map(k=>{
                  const {label,unit,model}=parameters.find(p=>p.has(k))!.get(k)!;
                  return row((sharedModel?'':model+' · ')+label+' ('+(unit||t('未注明单位','unit unspecified'))+')',(_,i)=>{
                    const n=parameters[i].get(k)?.value;
                    return typeof n==='number'?<ReadableNumber value={n}/>:n;
                  },k);
                })}
                {!keys.length&&<tr><td colSpan={columns.length+1}>{allKeys.length?t('没有不同的参数。','No parameter differences.'):t('无可显示的参数。','No parameters available.')}</td></tr>}
                {parameters.some(p=>!p.size)&&row(t('原始参数','Raw parameters'),(d,i)=>!parameters[i].size&&d.model?.parameters_yaml?<pre>{d.model.parameters_yaml}</pre>:missing)}
              </>}
              {view==='values'&&<>
                {row(t('温度范围','Temperature range'),d=>range(d,true))}
                {row(t('压力范围','Pressure range'),d=>range(d,false))}
                {values.length>0?<>
                  {row(t('计算状态','Calculation'),(_,i)=>values[i]?.error?<span role="alert">{values[i].error}</span>:t('已计算','Calculated'))}
                  {fields.map(key=>{
                    const units=[...new Set(values.filter(x=>x.properties&&key in x.properties).map(x=>x.units?.[key]||''))];
                    return <Fragment key={key}>{units.map(unit=>row(thermoNames[key]+(unit?' ('+unit+')':''),(_,i)=>{
                      const n=values[i]?.properties?.[key];
                      return typeof n==='number'&&Number.isFinite(n)&&(values[i].units?.[key]||'')===unit?<ReadableNumber value={n}/>:missing;
                    },key+unit))}</Fragment>;
                  })}
                </>:<tr><td colSpan={columns.length+1}>{t('设置温压后点击“计算性质”。','Set temperature and pressure, then click Calculate.')}</td></tr>}
              </>}
            </tbody>
          </table>
        </div>
        {view==='values'&&values.some(v=>v.properties&&Object.values(v.properties).some(x=>x==null))&&<small className="compare-note">{t('— 表示该模型或计算环境未提供此项数值。','— indicates a value unavailable from the model or runtime.')}</small>}
      </>}
    </section>
  </Modal>;
}
