import {useRef} from 'react';
import {t,useLanguage} from './i18n';
import {ArrowRight,Check,Plus,X} from 'lucide-react';
import type {Config,SimSpecies} from './simulation-types';
import {activeDiagramConditions,changeDiagramAxis,compositionIsControlled,defaultDiagram,diagramDefaultValue,diagramIdentity,diagramLabel,diagramNeedsCharge,diagramProblems,diagramVariables,fixedIsOverridden,sameDiagramQuantity,type DiagramAxis,type DiagramCondition,type DiagramTarget,type DiagramVariable} from './simulation-diagram';
import './predominance.css';

type Props={config:Config;items:SimSpecies[];patch:(p:Partial<Config>)=>void;disabled?:boolean;onNavigate?:(tab:'species'|'materials'|'activity')=>void};
export function PredominanceSettings({config,items,patch,disabled=false,onNavigate}:Props){
 useLanguage();
 const root=useRef<HTMLFieldSetElement>(null);
 const d=config.diagram||defaultDiagram(config,items),set=(p:Partial<typeof d>)=>patch({diagram:{...d,...p}});
 const chosen=items.filter(s=>config.species.includes(s.name)&&!s.disabled);
 const elements=[...new Set(chosen.filter(s=>s.phase==='aqueous').flatMap(s=>s.elements))].sort();
 const active=activeDiagramConditions(d),problems=diagramProblems({...config,diagram:d},items);
 const problemLabel=(field:string)=>{const axis=field.match(/^([xy])-(min|max|count|target|scale)$/);if(axis)return (axis[1]==='x'?t('横轴','X axis'):t('纵轴','Y axis'))+' · '+({min:t('起点','From'),max:t('终点','To'),count:t('点数','Nodes'),target:t('变量','Variable'),scale:t('刻度','Spacing')}[axis[2]]||'');const fixed=field.match(/^fixed-(\d+)-/);if(fixed)return t('固定条件','Fixed condition')+' '+(Number(fixed[1])+1);return ({species:'Species',materials:t('初始物质','Initial composition'),element:t('研究元素','Element'),threshold:t('矿物阈值','Mineral threshold'),charge:t('电荷平衡','Charge balance'),compositions:'Compositions','add-condition':t('固定条件','Fixed conditions')} as Record<string,string>)[field]||config.materials.find(m=>field==='composition-'+m.id)?.name||'';};
 const problem=(field:string)=>problems.find(p=>p.field===field)?.message;
 const attributes=(field:string)=>({id:'diagram-'+field,'aria-invalid':!!problem(field),'aria-describedby':problem(field)?'diagram-error-'+field:undefined});
 const feedback=(field:string)=>problem(field)&&<small className="diagram-field-error" id={'diagram-error-'+field}>{problem(field)}</small>;
 const jump=(field:string)=>{if((field==='species'||field==='materials')&&onNavigate){onNavigate(field);return;}const node=Array.from(root.current?.querySelectorAll<HTMLElement>('[id]')||[]).find(n=>n.id==='diagram-'+field);node?.scrollIntoView({block:'center',behavior:'smooth'});(node?.matches('input,select,button')?node:node?.querySelector<HTMLElement>('input,select,button'))?.focus({preventScroll:true});};
 const subject=(c:DiagramTarget)=>c.variable==='composition'?config.materials.find(m=>m.id===c.material_id)?.name||c.material_id:['activity','fugacity'].includes(c.variable)?c.species:undefined;
 const describe=(c:DiagramTarget)=>[diagramLabel(c.variable),subject(c)].filter(Boolean).join(' · ');
 const candidates=(v:DiagramVariable):DiagramTarget[]=>v==='composition'?config.materials.map(m=>({variable:v,material_id:m.id})):['activity','fugacity'].includes(v)?(v==='activity'?chosen:items).filter(s=>!s.disabled&&s.phase===(v==='activity'?'aqueous':'gas')).map(s=>({variable:v,species:s.name})):[{variable:v}];
 const freeTarget=(v:DiagramVariable,used:DiagramTarget[])=>candidates(v).find(c=>!used.some(old=>sameDiagramQuantity(old,c)));
 function target(c:DiagramTarget,change:(v:DiagramTarget)=>void,label:string,field:string,used:DiagramTarget[]){
  const options=candidates(c.variable),currentAvailable=options.some(a=>diagramIdentity(a)===diagramIdentity(c));
  return <div className="diagram-target">
   <select {...attributes(field+'-target')} aria-label={label} value={c.variable} onChange={e=>{const next=freeTarget(e.target.value as DiagramVariable,used);if(next)change(next);}}>
    {diagramVariables.map(v=><option key={v} value={v} disabled={v!==c.variable&&!freeTarget(v,used)}>{diagramLabel(v)}</option>)}
   </select>
   {['activity','fugacity','composition'].includes(c.variable)&&<select aria-label={label+' '+(c.variable==='composition'?'composition':'species')} value={c.variable==='composition'?c.material_id||'':c.species||''} onChange={e=>change({variable:c.variable,...(c.variable==='composition'?{material_id:e.target.value}:{species:e.target.value})})}>
    <option value="">{t('请选择…','Choose…')}</option>
    {!currentAvailable&&subject(c)&&<option value={c.variable==='composition'?c.material_id:c.species} disabled>{subject(c)} · {t('不可用','unavailable')}</option>}
    {options.map(a=><option key={diagramIdentity(a)} value={a.variable==='composition'?a.material_id:a.species} disabled={used.some(old=>sameDiagramQuantity(old,a))}>{a.variable==='composition'?config.materials.find(m=>m.id===a.material_id)?.name:a.species}</option>)}
   </select>}
   {feedback(field+'-target')}
  </div>;
 }
 function axis(key:'x'|'y',label:string){
  const a=d[key],edit=(p:Partial<DiagramAxis>)=>set({[key]:{...a,...p}});
  return <section className="diagram-axis"><h3><span>{key.toUpperCase()}</span>{label}</h3>
   {target(a,c=>patch({diagram:changeDiagramAxis(d,key,c)}),label,key,[d[key==='x'?'y':'x']])}
   <div className="diagram-range">{(['min','max','count'] as const).map((k,i)=>{const caption=[t('起点','From'),t('终点','To'),t('点数','Nodes')][i];return <label key={k}>{caption}<input {...attributes(key+'-'+k)} aria-label={label+' '+caption} type="number" step={k==='count'?1:'any'} min={k==='count'?2:undefined} max={k==='count'?201:undefined} value={Number.isFinite(a[k])?a[k]:''} onChange={e=>edit({[k]:e.target.valueAsNumber})}/>{feedback(key+'-'+k)}</label>;})}</div>
   <label className="diagram-scale">{t('刻度','Spacing')}<select {...attributes(key+'-scale')} value={a.scale} aria-label={label+' '+t('刻度','Spacing')} onChange={e=>edit({scale:e.target.value as 'linear'|'log'})}><option value="linear">{t('线性','Linear')}</option>{!['ph','pe','eh','temperature'].includes(a.variable)&&<option value="log">{t('对数','Logarithmic')}</option>}</select></label>{feedback(key+'-scale')}
  </section>;
 }
 const fixed=d.fixed.map((c,i)=>({c,i})).filter(({c})=>!fixedIsOverridden(d,c));
 const missingTargets=diagramVariables.filter(v=>freeTarget(v,active));
 const showThreshold=d.view==='assemblage'||chosen.some(s=>s.phase==='mineral')||!!problem('threshold');
 const total=d.x.count*d.y.count,ready=!problems.length;
 return <fieldset ref={root} className="diagram-settings" disabled={disabled}>
  <header className="diagram-intro"><div><h2>{t('优势图','Predominance diagram')}</h2><p>{t('选研究对象和两个变化条件，其余保持不变。每个网格点独立求平衡。','Choose what to study and two conditions to vary. Each grid node is an independent equilibrium.')}</p></div><span className={'diagram-count'+(ready?' is-ready':'')}>{ready?<><Check size={15}/>{total.toLocaleString()} {t('个网格点','grid nodes')}</>:t('待完成设置','Setup in progress')}</span></header>
  {!chosen.length&&<div className="diagram-prerequisite" id="diagram-species"><p>{t('先选出平衡时允许出现的 species，再填写初始 composition。','First choose the species allowed at equilibrium, then enter the initial compositions.')}</p><button type="button" className="text-btn" onClick={()=>onNavigate?.('species')}>{t('选择 species','Choose species')}<ArrowRight size={15}/></button></div>}
  <section className="diagram-step" id="diagram-subject"><div className="diagram-step-heading"><span>1</span><h3>{t('研究对象','What to study')}</h3></div>
   <div className="diagram-subject"><label>{t('显示内容','Map type')}<select value={d.view} onChange={e=>set({view:e.target.value as typeof d.view})}><option value="aqueous">{t('水相 species 优势区','Aqueous species predominance')}</option><option value="assemblage">{t('矿物组合','Mineral assemblages')}</option></select></label>
   {d.view==='aqueous'&&<label>{t('研究元素','Element')}<select {...attributes('element')} aria-label={t('研究元素','Element')} value={d.element} onChange={e=>set({element:e.target.value})}><option value="">{t('选择元素','Choose element')}</option>{elements.map(e=><option key={e}>{e}</option>)}</select>{feedback('element')}</label>}
   {showThreshold&&<label>{t('矿物报告阈值 / mol','Mineral reporting threshold / mol')}<input {...attributes('threshold')} aria-label={t('矿物报告阈值','Mineral reporting threshold')} type="number" step="any" min="1e-20" max="1" value={Number.isFinite(d.mineral_threshold_mol)?d.mineral_threshold_mol:''} onChange={e=>set({mineral_threshold_mol:e.target.valueAsNumber})}/>{feedback('threshold')}</label>}</div>
   <p>{d.view==='aqueous'?t('比较各 species 中该元素的摩尔数，仅对溶解部分判定优势。所选矿物仍参与平衡。','Compare the moles of this element in each dissolved species. Selected minerals still participate in equilibrium.'):t('显示超过报告阈值的共存矿物。矿物含量不表示稳定性排序。','Show coexisting minerals above the reporting threshold. Amount is not a ranking of mineral stability.')}</p>
  </section>
  <section className="diagram-step"><div className="diagram-step-heading"><span>2</span><h3>{t('两个变化条件','Two varying conditions')}</h3></div><div className="diagram-axes">{axis('x',t('横轴','X axis'))}{axis('y',t('纵轴','Y axis'))}</div><p>{t('点数越多，区域边界越细；总计算量为横轴点数 × 纵轴点数。','More nodes give finer region boundaries. Total calculations = X nodes × Y nodes.')}</p></section>
  <section className="diagram-step"><div className="diagram-step-heading"><span>3</span><h3>{t('其余条件与初始物质','Fixed conditions and initial material')}</h3></div>
   <div className="diagram-fixed-layout"><section className="diagram-section"><h4>{t('固定条件','Fixed conditions')}</h4>
    <p className="diagram-axis-note">{t('随坐标轴变化：','Set by the axes: ')}{[d.x,d.y].map(describe).join(' · ')}</p>
    {fixed.map(({c,i})=><div className="diagram-fixed-row" key={i}>
     {target(c,v=>set({fixed:d.fixed.map((old,j)=>j===i?{...v,value:v.variable===old.variable?old.value:diagramDefaultValue(v.variable)}:old)}),t(`固定条件 ${i+1}`,`Fixed condition ${i+1}`),'fixed-'+i,active.filter(a=>a!==c))}
     <label className="diagram-fixed-value"><span className="sr-only">{t('数值','Value')}</span><input {...attributes('fixed-'+i+'-value')} aria-label={t(`固定条件 ${i+1} 数值`,`Fixed condition ${i+1} value`)} type="number" step="any" value={Number.isFinite(c.value)?c.value:''} onChange={e=>set({fixed:d.fixed.map((old,j)=>j===i?{...old,value:e.target.valueAsNumber}:old)})}/>{feedback('fixed-'+i+'-value')}</label>
     <button type="button" className="text-btn diagram-remove" aria-label={t(`删除固定条件 ${i+1}`,`Remove fixed condition ${i+1}`)} onClick={()=>set({fixed:d.fixed.filter((_,j)=>j!==i)})}><X size={16}/></button>
    </div>)}
    <label className="diagram-add"><Plus size={16}/><select {...attributes('add-condition')} aria-label={t('添加固定条件','Add fixed condition')} value="" disabled={d.fixed.length>=20||!missingTargets.length||disabled} onChange={e=>{const next=freeTarget(e.target.value as DiagramVariable,active);if(next)set({fixed:[...d.fixed,{...next,value:diagramDefaultValue(next.variable)}]});}}><option value="" disabled>{t('添加固定条件…','Add fixed condition…')}</option>{missingTargets.map(v=><option key={v} value={v}>{diagramLabel(v)}</option>)}</select></label>{feedback('add-condition')}
   </section>
   <section className="diagram-section" id="diagram-compositions"><div className="diagram-section-heading"><h4>{t('每点初始 composition','Initial composition at each node')}</h4>{onNavigate&&<button className="text-btn" type="button" onClick={()=>onNavigate('materials')}>{t('编辑','Edit')}<ArrowRight size={14}/></button>}</div>
    {config.materials.map(m=><label className="diagram-composition" key={m.id}><span>{m.name}</span>{compositionIsControlled(d,m.id)?<span className="diagram-in-axis">{t('由上方条件指定','Set by a condition above')}</span>:<span><input {...attributes('composition-'+m.id)} type="number" min="0" step="any" aria-label={m.name+' '+t('份数','portions')} value={Number.isFinite(d.compositions[m.id]??0)?d.compositions[m.id]??0:''} onChange={e=>set({compositions:{...d.compositions,[m.id]:e.target.valueAsNumber}})}/>{feedback('composition-'+m.id)}</span>}<span>{t('份','portions')}</span></label>)}
    {Object.keys(d.compositions).filter(id=>!config.materials.some(m=>m.id===id)).map(id=><div className="diagram-missing-composition" id={'diagram-composition-'+id} key={id}><span>{t('已删除的 composition','Deleted composition')}: {id}</span><button type="button" className="text-btn" onClick={()=>set({compositions:Object.fromEntries(Object.entries(d.compositions).filter(([key])=>key!==id))})}>{t('移除引用','Remove reference')}</button></div>)}
    {feedback('compositions')}<p>{t('0 份表示不加入。每点重新取料，不接收其他点的产物。','Zero portions excludes a composition. Each node uses fresh material, without products from other nodes.')}</p>
   </section></div>
   {diagramNeedsCharge(d,chosen)&&<section className="diagram-charge"><label>{t('电荷平衡离子','Charge-balancing ion')}<select {...attributes('charge')} aria-label={t('电荷平衡 species','Charge-balancing species')} value={d.charge_balance_species} onChange={e=>set({charge_balance_species:e.target.value})}><option value="">{t('选择水相离子','Choose an aqueous ion')}</option>{chosen.filter(s=>s.phase==='aqueous'&&s.charge!==0).map(s=><option key={s.name}>{s.name}</option>)}</select>{feedback('charge')}</label><p>{t('固定 pH、Eh / pe 或带电 species 的 activity 会与外界交换物质。此离子补偿电荷；全部净交换量会保存在结果中。','Fixing pH, Eh / pe or a charged-species activity exchanges material with the surroundings. This ion compensates charge; all net exchanges are recorded.')}</p></section>}
  </section>
  <footer className={'diagram-review'+(ready?' is-ready':'')} aria-live="polite">{ready?<><Check size={18}/><div><strong>{t('条件已填写','Conditions are filled in')}</strong><p>{t(`${d.x.count} × ${d.y.count} = ${total.toLocaleString()} 个独立平衡点。可以直接运行，运行前会自动检查设置。`,`${d.x.count} × ${d.y.count} = ${total.toLocaleString()} independent equilibria. Run when ready; settings are checked automatically before calculation.`)}</p></div></>:<div><strong>{t('还需完成','Still to complete')}</strong><ul>{problems.filter((p,i,all)=>all.findIndex(q=>q.field===p.field)===i).map(p=><li key={p.field}><button type="button" onClick={()=>jump(p.field)}>{problemLabel(p.field)}: {p.message}<ArrowRight size={13}/></button></li>)}</ul></div>}</footer>
 </fieldset>;
}
