import {useRef,useState} from 'react';
import {save} from '@tauri-apps/plugin-dialog';
import {Download} from 'lucide-react';
import {t} from './i18n';
import {simulationCall,simulationError} from './simulation-api';
import {readingNumber} from './database-reading';
import {translateDatabaseMessage} from './i18n-database-errors';
import {ChartExport,wrapFigureText,type LegendItem} from './ChartExport';
import {MeasurementImport,type ImportContext} from './MeasurementImport';
import './research.css';

export type Sample={x:number;value:number|null;temperature_c:number;pressure_bar:number;error?:string;method?:string;breakBefore?:boolean};
export type Pair=Partial<Sample>&{a?:number;b?:number;pass?:number;step?:number;observed:number;predicted?:number;residual?:number;candidates?:number;controlled?:boolean;control_reason?:string};
export type Compared={unit:string;comparisons:Pair[];statistics:{matched:number;unmatched:number;controlled?:number;scored?:number;rmse?:number;mae?:number;bias?:number}};
export type Series={id:string;name:string;reaction:string;points:Sample[]};
const colors=['#4167dd','#009984','#db7e25','#ae53c6','#b74966','#699632'];
export const numberText=(value?:number|null)=>typeof value==='number'&&Number.isFinite(value)?readingNumber(value,7):'—';
export function parseRows(text:string,width:number){
  if(!text.trim())return [];
  const rows:number[][]=[];
  for(const [i,line] of text.split(/\r?\n/).entries()){
    if(!line.trim())continue;
    const cells=line.split(/[\t,，;]/);
    if(cells.length!==width||!cells.every(s=>/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s.trim())&&Number.isFinite(Number(s))))
      throw new Error(t('请检查数据行 ','Check row ')+(i+1)+t('，需要 ',' · expected ')+width+t(' 列数字，不含表头。',' numeric columns without headers.'));
    rows.push(cells.map(Number));
  }
  if(rows.length>300)throw new Error(t('一次最多对照 300 个实测值。','Compare up to 300 measurements at a time.'));
  return rows;
}
export function csvText(rows:unknown[][]){
  return rows.map(row=>row.map(value=>{
    const s=String(value??'');
    const safe=typeof value==='string'&&/^\s*[=+@-]/.test(s)?"'"+s:s;
    return '"'+safe.replace(/"/g,'""')+'"';
  }).join(',')).join('\r\n');
}
export function ExportData({rows,filename}:{rows:unknown[][];filename:string}){
  const [note,setNote]=useState(''),[busy,setBusy]=useState(false);
  const run=async()=>{
    setBusy(true);setNote('');
    try{
      const path=await save({defaultPath:filename+'.csv',filters:[{name:'CSV',extensions:['csv']}]});
      if(!path)return;
      const bytes=new TextEncoder().encode('\ufeff'+csvText(rows));
      let data='';
      for(let i=0;i<bytes.length;i+=24576)data+=btoa(String.fromCharCode(...bytes.subarray(i,i+24576)));
      const result=await simulationCall('save_artifact',{path,data});
      if(result.success!==true)throw new Error(t('文件未保存。','File not saved.'));
      setNote(t('已保存','Saved'));
    }catch(e){setNote(simulationError(e));}finally{setBusy(false);}
  };
  return <div className="research-export"><small role="status">{note}</small>
    <button className="secondary" disabled={busy} onClick={run}><Download size={14}/> CSV</button></div>;
}
export function RowInput({label,hint,text,change,contextKey,...context}:ImportContext&{label:string;hint:string;text:string;change:(s:string)=>void;contextKey?:string}){
  return <div className="research-paste">
    <label className="research-paste"><span>{label}</span>
      <textarea rows={3} value={text} onChange={e=>change(e.target.value)} placeholder={hint} spellCheck={false}/>
    </label>
    <MeasurementImport key={JSON.stringify([contextKey,context])} context={context} replace={!!text.trim()} change={change}/>
  </div>;
}
export function reason(code:string){
  const labels:Record<string,string>={unmatched:t('未找到该条件','No matching condition'),ambiguous:t('多个匹配点','Multiple matches'),
    failed:t('该点未收敛','Failed point'),missing:t('没有该项数值','Value unavailable')};
  return labels[code]||translateDatabaseMessage(code);
}
export function Residuals({result,mode,diagram}:{result:Compared;diagram?:boolean;mode:'curve'|'conditions'|'position'}){
  const s=result.statistics,position=mode==='position';
  return <div className="residuals">
    <div className="research-stats">
      <strong>{t('已匹配','Matched')} {s.matched} / {s.matched+s.unmatched}</strong>
      {!!s.controlled&&<span className="research-control-note">{t('约束或守恒量','Controlled or conserved')} {s.controlled} · {t('仅核对，参与统计的点数','Excluded from scores. Points scored')} {s.scored}</span>}
      {(s.scored??s.matched)>0&&<><span>{t('平均偏差','Mean bias')} {numberText(s.bias)}</span>
      <span>MAE {numberText(s.mae)}</span><span>RMSE {numberText(s.rmse)}</span></>}
      <small>{t('偏差 = 计算 − 实测','Residual = calculated − measured')}{result.unit!=='1'&&' · '+result.unit}</small>
    </div>
    <div className="research-table"><table>
      <thead><tr>{mode!=='curve'&&<><th>{diagram?t('行','Row'):t('轮次','Round')}</th><th>{diagram?t('列','Column'):t('位置','Step')}</th></>}
        <th>T / °C</th><th>P / bar</th><th>{t('实测','Observed')}</th><th>{t('计算','Calculated')}</th><th>{t('偏差','Residual')}</th>
      </tr></thead>
      <tbody>{result.comparisons.map((r,i)=><tr key={i}>
        {mode!=='curve'&&<><td>{r.pass??(position?r.a:'—')}</td><td>{r.step??(position?r.b:'—')}</td></>}
        <td>{numberText(r.temperature_c??(position?undefined:r.a))}</td><td>{numberText(r.pressure_bar??(position?undefined:r.b))}</td>
        <td>{numberText(r.observed)}</td>{r.error?<td colSpan={2} className="research-warning">{reason(r.error)}{r.candidates?' · '+r.candidates:''}</td>:
        <><td>{numberText(r.predicted)}</td><td>{numberText(r.residual)}{r.controlled&&<small> · {r.control_reason==='balance'?t('守恒','Balance'):t('约束','Input')}</small>}</td></>}</tr>)}</tbody></table></div>
  </div>;
}
function extent(numbers:number[]){
  let a=Infinity,b=-Infinity;
  for(const n of numbers){a=Math.min(a,n);b=Math.max(b,n);}
  const span=b-a;
  // Avoid turning machine noise into a full-height trend. Keep the actual samples.
  const scale=Math.max(Math.abs(a),Math.abs(b));
  const pad=scale===0?1e-9:span<=scale*1e-12?scale*.04:Math.max(span*.07,scale*5e-5);
  return [a-pad,b+pad,a,b];
}
function ticks(a:number,b:number,parts:number){
  const n=(b-a)/parts;
  const precision=Math.max(0,Math.ceil(-Math.log10(Math.abs(n)))+1);
  return Array.from({length:parts+1},(_,i)=>{
    const v=a+i*n;
    const plain=Number(v.toFixed(Math.min(precision,10))).toString();
    const label=Math.abs(v)<1e-12*Math.abs(n)?'0':precision>7||plain.length>10?v.toExponential(5):plain;
    return {v,label};
  });
}
type PlotProps={
  lines?:Series[];pairs:Pair[];xTitle:string;yTitle:string;scatter?:boolean;subtitle?:string;filename?:string;
  selectedX?:number;onCursor?:(x:number,index:number)=>void;
};
export function Plot({lines=[],pairs,xTitle,yTitle,scatter=false,subtitle,filename,selectedX,onCursor}:PlotProps){
  const [index,setIndex]=useState(0);
  const ref=useRef<SVGSVGElement>(null);
  const [hidden,setHidden]=useState<string[]>([]);
  const visible=lines.map((s,i)=>({...s,color:colors[i%colors.length]})).filter(s=>!hidden.includes(s.id));
  const measured=pairs.filter(r=>scatter?r.predicted!=null:r.x!=null);
  const xs=Array.from(new Set(lines.flatMap(s=>s.points.map(p=>p.x))));
  const xValues=scatter?measured.map(p=>p.observed):[...xs,...measured.map(p=>p.x!)];
  const yValues=scatter?measured.map(p=>p.predicted!):[...visible.flatMap(s=>s.points.map(p=>p.value).filter((y):y is number=>y!==null)),...measured.map(p=>p.observed)];
  const xDomain=extent(scatter?[...xValues,...yValues]:xValues);
  const [xmin,xmax,minX,maxX]=xDomain,[ymin,ymax]=scatter?xDomain:extent(yValues);
  if(!yValues.length||!xValues.length||![xmax-xmin,ymax-ymin].every(n=>Number.isFinite(n)&&n>0))
    return <p className="research-empty">{t('没有可绘制的点，请检查下方说明。','No plottable points. Check the details below.')}</p>;
  const steps=!scatter&&!measured.length&&xs.every((n,i)=>Number.isInteger(n)&&n===minX+i);
  const labelsX=scatter?ticks(xmin,xmax,3):minX===maxX?[{v:minX,label:numberText(minX)}]:
    steps?ticks(minX,maxX,Math.min(5,xs.length-1)).map(({v})=>({v:Math.round(v),label:String(Math.round(v))})):(maxX-minX<(xmax-xmin)*.8?ticks(xmin,xmax,5):ticks(minX,maxX,5));
  const width=scatter?438:810,L=scatter?96:104,R=width-(scatter?50:58);
  const ylabel=wrapFigureText(yTitle,width-L-8,13),xlabel=wrapFigureText(xTitle,width-Math.abs(L+R-width)-8,13);
  const T=28+16*(ylabel.length-1),B=T+(scatter?188:158),height=B+49+16*(xlabel.length-1);
  const x=(n:number)=>L+(R-L)*(n-xmin)/(xmax-xmin);
  const y=(n:number)=>B-(B-T)*(n-ymin)/(ymax-ymin);
  const nearest=(target:number)=>xs.reduce((best,v,i)=>Math.abs(v-target)<Math.abs(xs[best]-target)?i:best,0);
  const cursor=selectedX==null?Math.min(index,xs.length-1):nearest(selectedX);
  const choose=(i:number)=>{if(i!==cursor){setIndex(i);onCursor?.(xs[i],i);}};
  const move=(e:React.PointerEvent)=>{
    const m=ref.current?.getScreenCTM();if(!m||!xs.length)return;
    const pos=new DOMPoint(e.clientX,e.clientY).matrixTransform(m.inverse()).x;
    if(Number.isFinite(pos))choose(nearest(xmin+(pos-L)/(R-L)*(xmax-xmin)));
  };
  const unit=xTitle.match(/\s+\/\s+(.+)$/)?.[1];
  const controlled=scatter&&measured.some(p=>p.controlled);
  const controlLabel=t('受约束或守恒的点','Controlled or conserved'),controlColor='#bc711d';
  const legend:LegendItem[]=visible.filter(s=>s.points.some(p=>p.value!=null)).map(s=>({label:s.name,color:s.color,symbol:'line'}));
  if(measured.some(p=>!scatter||!p.controlled))legend.push({label:scatter?t('对照点','Comparison points'):t('实测','Observed'),symbol:'observed'});
  if(controlled)legend.push({label:controlLabel,color:controlColor,symbol:'controlled'});
  if(scatter)legend.push({label:t('计算值 = 实测值','Calculated = observed'),symbol:'dashed'});
  return <div className={'research-plot'+(scatter?' parity':'')}>
    <svg role="img" aria-label={yTitle+' / '+xTitle} ref={ref} viewBox={'0 0 '+width+' '+height} onPointerMove={move} onPointerDown={move}>
      {ylabel.map((label,i)=><text key={'y'+i} x={L} y={16+16*i}>{label}</text>)}
      {ticks(ymin,ymax,4).map(({v,label},i)=><g key={i}>
        <line x1={L} x2={R} y1={y(v)} y2={y(v)} stroke="var(--line)"/>
        <text x={L-9} y={y(v)+4} textAnchor="end">{label}</text></g>)}
      {labelsX.map(({v,label},i)=><g key={i}>
        <text x={x(v)} y={B+18} textAnchor="middle" style={scatter&&label.length>9?{fontSize:10}:undefined}>{label}</text></g>)}
      {xlabel.map((label,i)=><text key={'x'+i} x={(L+R)/2} y={B+44+16*i} textAnchor="middle">{label}</text>)}
      {scatter&&<line x1={L} x2={R} y1={B} y2={T} stroke="var(--muted)" strokeDasharray="5 4"/>}
      {visible.map(s=><g key={s.id} stroke={s.color}>
        <path fill="none" strokeWidth={2.3} d={s.points.map((p,i)=>p.value==null?'':((i&&!p.breakBefore&&s.points[i-1].value!=null)?'L':'M')+x(p.x)+' '+y(p.value)).join(' ')}/>
        {s.points.map((p,i)=>{
          if(p.value==null)return null;
          const active=p.x===xs[cursor],radius=s.points.length>80?1:2.2;
          const dense=s.points.length>800&&s.points[i-1]?.value!=null&&s.points[i+1]?.value!=null;
          if(dense&&!active)return null;
          return <circle key={i} cx={x(p.x)} cy={y(p.value)} r={active?4.6:radius} data-cursor={dense?true:undefined} data-radius={active?radius:undefined}
            fill={active?'var(--surface)':s.color} strokeWidth={1.7}/>;
        })}
      </g>)}
      {!scatter&&xs.length>0&&<line data-cursor="" x1={x(xs[cursor])} x2={x(xs[cursor])} y1={T} y2={B} stroke="var(--muted)" strokeDasharray="3 4"/>}
      {measured.map((p,i)=><g key={i} transform={'translate('+x(scatter?p.observed:p.x!)+','+y(scatter?p.predicted!:p.observed)+')'}>
        <title>{numberText(p.observed)} · {numberText(p.predicted)}{scatter&&p.controlled?' · '+controlLabel:''}</title>
        {scatter&&p.controlled?<circle r={5.5} fill="none" stroke={controlColor} strokeWidth={2}/>:
          <path d="M0 -5 L5 0 0 5 -5 0 Z" fill="var(--text)" stroke="var(--surface)" strokeWidth={1.2}/>}
      </g>)}
    </svg>
    {!scatter&&xs.length>0&&<><div className="research-cursor">
      <b>{unit?numberText(xs[cursor])+' '+unit:xTitle+' '+numberText(xs[cursor])}</b>
      <input type="range" min={0} max={xs.length-1} value={cursor} disabled={xs.length<2} aria-label={t('采样点','Sample point')} onChange={e=>choose(+e.target.value)}/>
      <span>{cursor+1} / {xs.length}</span></div>
      <div className="research-legend">{lines.map((s,i)=><button key={s.id} aria-pressed={!hidden.includes(s.id)}
        disabled={!hidden.includes(s.id)&&!visible.some(line=>line.id!==s.id&&line.points.some(p=>p.value!=null))}
        onClick={()=>setHidden(h=>h.includes(s.id)?h.filter(k=>k!==s.id):[...h,s.id])}>
        <i style={{background:colors[i%colors.length]}}/>{s.name}<strong>{s.points.some(p=>p.value!=null)?numberText(s.points.find(p=>p.x===xs[cursor])?.value):t('不可用','Unavailable')}</strong></button>)}
        {measured.length>0&&<span>◆ {t('实测','Observed')}</span>}</div></>}
    {scatter&&<small>{controlled&&<><span className="research-controlled">◯</span> {controlLabel} · </>}{t('虚线表示计算值与实测值相等。','The dashed line indicates agreement.')}</small>}
    <ChartExport chart={ref} legend={legend} subtitle={subtitle} filename={filename}/>
  </div>;
}
