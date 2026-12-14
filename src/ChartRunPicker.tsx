import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {open} from '@tauri-apps/plugin-dialog';
import {FolderOpen,X} from 'lucide-react';
import {registerMessages,t,useLanguage} from './i18n';
import {simulationCall,simulationError} from './simulation-api';
import {resultMetrics,chartSelection,type Quantity,type ChartSelection} from './ElementProfile';
import type {ResultHistoryEntry} from './result-history';
import './chart-run-picker.css';

registerMessages({
  '所选文件夹包含同一次模拟的副本，请选择不同的计算结果。':'Two folders contain the same run. Choose distinct runs.',
  '主图叠加仅支持反应路径结果。':'Only reaction path results can be added to this chart.',
  '所选结果在该轮没有可用的指标值。':'The selected quantity is unavailable in this round.',
  '所选结果在该轮没有可配对的横纵轴数值。':'No samples in this round have values for both axes.',
  '所选结果中的相态或指标单位不一致。':'Phase or quantity units differ between the selected runs.',
  '请选择可叠加的指标。':'Select a supported quantity to add to the chart.'
});

export type ChartAnchor={x:number;y:number};
export type ChartContext={quantities:Quantity[];xQuantity?:Quantity;xAxis?:string;unsupported:boolean};
export function chartContext(data:{quantities?:unknown;xQuantity?:unknown;xAxis?:unknown;needsX?:unknown}):ChartContext{
  const quantity=(value:unknown):Quantity=>{
    const {metric,species,element}=chartSelection(value);
    return {metric,...(species?{species}:{}),...(element?{element}:{})};
  };
  const x=quantity(data.xQuantity);
  return {
    quantities:Array.isArray(data.quantities)?data.quantities.map(quantity).filter(q=>q.metric):[],
    xQuantity:x.metric?x:undefined,xAxis:typeof data.xAxis==='string'?data.xAxis:undefined,
    unsupported:!!data.needsX&&!x.metric,
  };
}
type Props={
  source:string;recent:ResultHistoryEntry[];selection:ChartSelection;anchor?:ChartAnchor;chart?:ChartContext;
  onPlot:(runs:unknown[],q:Quantity)=>void;onClose:()=>void;onDetails:(paths:string[],q:Quantity)=>void;
};
const folder=(path:string)=>path.split(/[\\/]/).filter(Boolean).at(-1)||'';

export function ChartRunPicker({source,recent,selection,chart,anchor,onPlot,onClose,onDetails}:Props){
  useLanguage();
  const panel=useRef<HTMLDialogElement>(null),mounted=useRef(false);
  const [chosen,setChosen]=useState<string[]>([]),[extra,setExtra]=useState<string[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const {cycle=1}=selection,metrics=resultMetrics();
  const series=chart?.quantities??[];
  const [index,setIndex]=useState(()=>Math.max(0,series.findIndex(q=>q.metric===selection.metric&&q.species===selection.species&&q.element===selection.element)));
  const current=series[index]??selection;
  const {metric,species,element}=current;
  const quantity=metrics[metric];
  const caption=(q:Quantity)=>[q.species||q.element,metrics[q.metric][0],metrics[q.metric][1]==='1'?'':metrics[q.metric][1]].filter(Boolean).join(' · ');
  const supported=quantity&&!chart?.unsupported;
  const entries=recent.filter(e=>e.kind!=='workspace'&&e.completed!==0&&e.path!==source);
  const names=new Map(entries.map(e=>[e.path,e.name]));
  const options=Array.from(new Set([...extra,...names.keys()]));
  const duplicateFolders=new Set<string>(),seen=new Set<string>();
  for(const path of options){
    const leaf=folder(path);
    if(seen.has(leaf))duplicateFolders.add(leaf);
    seen.add(leaf);
  }
  useLayoutEffect(()=>{
    const dialog=panel.current!,box=dialog.parentElement!;
    const place=()=>{
      const {left,top,width,height}=box.getBoundingClientRect();
      const x=left+(anchor?.x??width/2),y=top+(anchor?.y??height/3);
      dialog.style.left=Math.max(8,Math.min(x,innerWidth-dialog.offsetWidth-10))+'px';
      dialog.style.top=Math.max(8,Math.min(y+5,innerHeight-dialog.offsetHeight-10))+'px';
    };
    dialog.showModal();place();
    const observer=new ResizeObserver(place);observer.observe(dialog);
    window.addEventListener('resize',place);
    return ()=>{observer.disconnect();window.removeEventListener('resize',place);dialog.close();};
  },[anchor]);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const change=(paths:string[])=>{
    if(paths.length>5){setError(t('最多可添加 5 组结果。','Add up to five runs.'));return false;}
    setError('');setChosen(paths);return true;
  };
  const browse=async()=>{
    setBusy(true);setError('');
    try{
      const paths=await open({multiple:true,directory:true,title:t('选择结果文件夹','Select result folders')});
      if(!mounted.current||!paths?.length)return;
      if(paths.includes(source)){setError(t('当前结果已经在图中。','The current run is already on the chart.'));return;}
      if(change(Array.from(new Set([...chosen,...paths]))))setExtra(Array.from(new Set([...paths,...extra])));
    }catch(e){if(mounted.current)setError(simulationError(e));}
    finally{if(mounted.current)setBusy(false);}
  };
  const add=async()=>{
    if(!chosen.length||!supported||busy)return;
    setBusy(true);setError('');
    try{
      const result=await simulationCall<{runs:unknown[]}>('overlay_runs',{paths:[source,...chosen],metric,species,element,cycle,x_quantity:chart?.xQuantity});
      if(mounted.current)onPlot(result.runs,current);
    }catch(e){if(mounted.current)setError(simulationError(e));}
    finally{if(mounted.current)setBusy(false);}
  };
  return <dialog ref={panel} className="chart-run-picker" aria-labelledby="compare-title"
    onCancel={onClose} onClick={e=>{if(e.target===panel.current)onClose();}}>
    <section>
      <header><strong id="compare-title">{t('比较模拟','Compare runs')}</strong>
        <button className="sim-icon-btn" aria-label={t('关闭','Close')} onClick={onClose}><X size={15}/></button></header>
      {quantity?<div className="chart-run-target">
        {series.length>1?<select disabled={busy} value={index} aria-label={t('比较指标','Compare quantity')} onChange={e=>{setIndex(+e.target.value);setError('');}}>
          {series.map((q,i)=><option key={i} value={i}>{caption(q)}</option>)}</select>:caption(current)}
        <span>{t('第 '+cycle+' 轮','Round '+cycle)}</span>
      </div>:<p>{t('请先选择可比较的纵轴指标，或查看输入差异。','Choose a supported Y quantity first, or compare inputs below.')}</p>}
      {chart?.unsupported&&<p>{t('此横轴没有独立坐标。请选择温度、压力、步号或可比较的指标。','Choose temperature, pressure, step or a supported X quantity for comparison.')}</p>}
      {options.length>0&&<div className="chart-run-list">
        {options.map(path=><label key={path} title={path}>
          <input type="checkbox" disabled={busy||(!chosen.includes(path)&&chosen.length>=5)} checked={chosen.includes(path)}
            onChange={e=>change(e.target.checked?[...chosen,path]:chosen.filter(p=>p!==path))}/>
          <span>{names.get(path)||folder(path)}</span>
          {((names.has(path)&&folder(path)!==names.get(path))||duplicateFolders.has(folder(path)))&&<small>{duplicateFolders.has(folder(path))?path:folder(path)}</small>}
        </label>)}
      </div>}
      <button type="button" className="text-btn" disabled={busy} onClick={browse}><FolderOpen size={15}/>{t('选择结果文件夹…','Choose result folders…')}</button>
      {error&&<p role="alert" className="inline-error">{error}</p>}
      <footer><button className="text-btn" disabled={busy} onClick={()=>onDetails([source,...chosen],current)}>{t('输入差异与逐点比较','Inputs and differences')}</button>
        {supported&&<button className="primary" disabled={busy||!chosen.length} onClick={add}>{busy?t('正在读取…','Reading…'):t('添加到图中','Add to chart')+(chosen.length?' ('+chosen.length+')':'')}</button>}
      </footer>
    </section>
  </dialog>;
}
