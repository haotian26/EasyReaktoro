import {t} from './i18n';
import type {Config,SimSpecies} from './simulation-types';

export type DiagramVariable='temperature'|'pressure'|'ph'|'eh'|'pe'|'activity'|'fugacity'|'composition';
export type DiagramTarget={variable:DiagramVariable;species?:string;material_id?:string};
export type DiagramAxis=DiagramTarget&{min:number;max:number;count:number;scale:'linear'|'log'};
export type DiagramCondition=DiagramTarget&{value:number};
export type DiagramDefinition={
 version:1;view:'aqueous'|'assemblage';element:string;x:DiagramAxis;y:DiagramAxis;
 fixed:DiagramCondition[];compositions:Record<string,number>;charge_balance_species:string;mineral_threshold_mol:number;
 /** Editor drafts survive axis changes, undo, and save/load; they never constrain a run. */
 axis_history?:Partial<Record<'x'|'y',Partial<Record<DiagramVariable,DiagramAxis>>>>;
};
export type DiagramProblem={field:string;message:string};
export const diagramVariables:DiagramVariable[]=['ph','eh','pe','temperature','pressure','activity','fugacity','composition'];
export const diagramLabel=(v:DiagramVariable):string=>({temperature:t('温度 / °C','Temperature / °C'),pressure:t('压力 / bar','Pressure / bar'),ph:'pH',eh:'Eh / V',pe:'pe',activity:'Activity',fugacity:'Fugacity / bar',composition:t('Composition 份数','Composition portions')}[v]);
export const diagramIdentity=(c:DiagramTarget)=>[c.variable,c.variable==='composition'?c.material_id:c.variable==='activity'||c.variable==='fugacity'?c.species:''].join(':');
export const sameDiagramQuantity=(a:DiagramTarget,b:DiagramTarget)=>diagramIdentity(a)===diagramIdentity(b)||['eh','pe'].includes(a.variable)&&['eh','pe'].includes(b.variable);
export const fixedIsOverridden=(d:DiagramDefinition,c:DiagramTarget)=>[d.x,d.y].some(a=>diagramIdentity(a)===diagramIdentity(c));
export const activeDiagramConditions=(d:DiagramDefinition)=>[d.x,d.y,...d.fixed.filter(c=>!fixedIsOverridden(d,c))];
export const compositionIsControlled=(d:DiagramDefinition,id:string)=>activeDiagramConditions(d).some(c=>c.variable==='composition'&&c.material_id===id);
/** Axis > fixed condition > stored portions. Only a known zero leaves a draft unused. */
export function diagramCompositionValues(d:DiagramDefinition,id:string):number[]{
 const control=activeDiagramConditions(d).find(c=>c.variable==='composition'&&c.material_id===id);
 return control?('min'in control?[control.min,control.max]:[control.value]):[d.compositions[id]??0];
}
export const diagramCompositionUnused=(d:DiagramDefinition,id:string)=>diagramCompositionValues(d,id).every(value=>value===0);
export const diagramNeedsCharge=(d:DiagramDefinition,items:readonly SimSpecies[])=>activeDiagramConditions(d).some(c=>['ph','eh','pe'].includes(c.variable)||c.variable==='activity'&&items.some(s=>s.name===c.species&&s.charge!==0));
export const diagramDefaultValue=(v:DiagramVariable)=>({temperature:25,pressure:1,ph:7,eh:0,pe:0,activity:1e-3,fugacity:1,composition:1}[v]);
export function defaultDiagramAxis(target:DiagramTarget,count=31):DiagramAxis{
 const bounds:Record<DiagramVariable,[number,number]>={temperature:[25,100],pressure:[1,100],ph:[2,12],eh:[-.5,1],pe:[-5,15],activity:[1e-8,1e-2],fugacity:[1e-6,1],composition:[.1,2]};
 const [min,max]=bounds[target.variable];return {...target,min,max,count,scale:['activity','fugacity'].includes(target.variable)?'log':'linear'};
}
export function changeDiagramAxis(d:DiagramDefinition,key:'x'|'y',target:DiagramTarget):DiagramDefinition{
 const old=d[key];
 // Choosing another species/composition does not change the numerical range.
 if(old.variable===target.variable)return {...d,[key]:{...old,...target}};
 const history={...d.axis_history,[key]:{...d.axis_history?.[key],[old.variable]:{...old}}};
 const next=history[key]?.[target.variable]||defaultDiagramAxis(target,old.count);
 // A remembered species may have moved to the other axis in the meantime.
 const restored=sameDiagramQuantity(next,d[key==='x'?'y':'x'])?{...next,...target}:next;
 return {...d,axis_history:history,[key]:{...restored}};
}
export function defaultDiagram(config:Config,items:SimSpecies[]):DiagramDefinition{
 const chosen=items.filter(s=>config.species.includes(s.name));
 const elements=[...new Set(chosen.filter(s=>s.phase==='aqueous'&&!s.is_water).flatMap(s=>s.elements))].filter(e=>!['H','O'].includes(e)).sort();
 return {version:1,view:'aqueous',element:elements[0]||'',x:defaultDiagramAxis({variable:'ph'}),y:defaultDiagramAxis({variable:'temperature'}),fixed:[{variable:'temperature',value:25},{variable:'pressure',value:1}],compositions:Object.fromEntries(config.materials.map(m=>[m.id,1])),charge_balance_species:chosen.find(s=>s.phase==='aqueous'&&s.charge<0&&s.elements.length===1&&s.elements[0]==='Cl')?.name||'',mineral_threshold_mol:1e-10};
}
export function diagramShape(d:unknown,allowDraft=false):d is DiagramDefinition{
 const obj=(x:any)=>!!x&&typeof x==='object'&&!Array.isArray(x),num=(x:any,draft=allowDraft)=>typeof x==='number'&&(draft||Number.isFinite(x));
 const target=(x:any)=>obj(x)&&diagramVariables.includes(x.variable)&&(x.species===undefined||typeof x.species==='string')&&(x.material_id===undefined||typeof x.material_id==='string');
 const axis=(x:any,draft=allowDraft)=>target(x)&&['min','max','count'].every(k=>num(x[k],draft))&&['linear','log'].includes(x.scale);
 const x=d as any;
 if(!(obj(x)&&x.version===1&&['aqueous','assemblage'].includes(x.view)&&typeof x.element==='string'&&axis(x.x)&&axis(x.y)&&Array.isArray(x.fixed)&&x.fixed.length<=20&&x.fixed.every((c:any)=>target(c)&&num(c.value,allowDraft||fixedIsOverridden(x,c)))&&obj(x.compositions)&&Object.keys(x.compositions).length<=100&&Object.entries(x.compositions).every(([id,n])=>num(n,allowDraft||compositionIsControlled(x,id)))&&typeof x.charge_balance_species==='string'&&num(x.mineral_threshold_mol)))return false;
 return x.axis_history===undefined||obj(x.axis_history)&&Object.entries(x.axis_history).every(([k,values])=>['x','y'].includes(k)&&obj(values)&&Object.entries(values as object).every(([v,a]:[string,any])=>diagramVariables.includes(v as DiagramVariable)&&a.variable===v&&axis(a,true)));
}
export function diagramProblems(config:Config,items:readonly SimSpecies[]):DiagramProblem[]{
 const d=config.diagram,errors:DiagramProblem[]=[];
 const add=(field:string,message:string)=>errors.push({field,message});
 if(!d||!diagramShape(d,true))return [{field:'subject',message:t('优势图设置格式不完整，请重新载入设置。','The diagram settings are incomplete. Reload the settings file.')}];
 const chosen=items.filter(s=>config.species.includes(s.name)&&!s.disabled);
 if(!chosen.length)add('species',t('先选择参与平衡的 species。','Select equilibrium species first.'));
 if(d.view==='aqueous'&&!chosen.some(s=>s.phase==='aqueous'&&s.elements.includes(d.element)))add('element',t('选择要研究的水相元素。','Choose an aqueous element to study.'));
 if(d.view==='assemblage'&&!chosen.some(s=>s.phase==='mineral'))add('species',t('请先选择要计算的矿物 species。','Select the mineral species to include.'));
 if(!Number.isFinite(d.mineral_threshold_mol)||d.mineral_threshold_mol<1e-20||d.mineral_threshold_mol>1)add('threshold',t('矿物报告阈值须在 1e-20 至 1 mol 之间。','The mineral reporting threshold must be between 1e-20 and 1 mol.'));
 const targetIssue=(c:DiagramTarget,field:string)=>{
  if(c.variable==='composition'&&!config.materials.some(m=>m.id===c.material_id))add(field+'-target',t('选择现有 composition。','Choose an existing composition.'));
  if(['activity','fugacity'].includes(c.variable)&&!(c.variable==='activity'?chosen:items).some(s=>s.name===c.species&&!s.disabled&&s.phase===(c.variable==='activity'?'aqueous':'gas')))add(field+'-target',t('选择可用的 species。','Choose an available species.'));
 };
 const numberIssue=(c:DiagramTarget,n:number,field:string)=>{
  if(!Number.isFinite(n))add(field,t('请填写数值。','Enter a value.'));
  else if(c.variable==='temperature'&&n<=-273.15)add(field,t('温度须高于 −273.15 °C。','Temperature must be above −273.15 °C.'));
  else if(['pressure','activity','fugacity'].includes(c.variable)&&n<=0)add(field,t('此数值须大于零。','This value must be positive.'));
  else if(c.variable==='composition'&&n<0)add(field,t('Composition 份数不能为负。','Composition portions cannot be negative.'));
 };
 if(sameDiagramQuantity(d.x,d.y))add('y-target',t('横纵轴须控制不同的量；Eh 与 pe 也不能同时指定。','Choose different quantities for X and Y; Eh and pe cannot be specified together.'));
 for(const key of ['x','y'] as const){const a=d[key];targetIssue(a,key);numberIssue(a,a.min,key+'-min');numberIssue(a,a.max,key+'-max');
  if(Number.isFinite(a.min)&&Number.isFinite(a.max)&&a.min>=a.max)add(key+'-max',t('终点须大于起点。','To must be greater than From.'));
  if(!Number.isInteger(a.count)||a.count<2||a.count>201)add(key+'-count',t('点数须为 2–201 的整数。','Use 2–201 whole-number nodes.'));
  if(a.scale==='log'&&a.min<=0)add(key+'-min',t('对数轴范围须大于零。','Logarithmic bounds must be positive.'));
  if(a.scale==='log'&&['ph','pe','eh','temperature'].includes(a.variable))add(key+'-scale',t('此变量使用线性刻度。','Use linear spacing for this variable.'));
 }
 if(d.x.count*d.y.count>20000||d.x.count*d.y.count*config.species.length>500000)add('y-count',t('网格超过 20,000 点或 500,000 条 species 记录，请减少点数。','The grid exceeds 20,000 nodes or 500,000 species records. Reduce the resolution.'));
 const seen:DiagramTarget[]=[d.x,d.y];
 d.fixed.forEach((c,i)=>{if(fixedIsOverridden(d,c))return;const key='fixed-'+i;targetIssue(c,key);numberIssue(c,c.value,key+'-value');if(seen.some(a=>sameDiagramQuantity(a,c)))add(key+'-target',t('此条件已在上方指定，请更换或删除重复项。','This condition is already specified above. Change or remove the duplicate.'));seen.push(c);});
 for(const v of ['temperature','pressure'] as const)if(!seen.some(c=>c.variable===v))add('add-condition',t(`请添加固定${v==='temperature'?'温度':'压力'}，或将其设为坐标轴。`,`Add a fixed ${v}, or use it as an axis.`));
 for(const [id,value] of Object.entries(d.compositions)){
  if(!config.materials.some(m=>m.id===id)){add('composition-'+id,t('此 composition 已删除，请移除引用。','This composition was deleted. Remove its reference.'));continue;}
  if(compositionIsControlled(d,id))continue;
  numberIssue({variable:'composition'},value,'composition-'+id);
 }
 for(const material of config.materials){
  const row=material.inputs.find(row=>!(Number.isFinite(row.amount)&&row.amount>=0)&&!(Number.isNaN(row.amount)&&diagramCompositionUnused(d,material.id)));
  if(row){add('materials',t(`请为 ${material.name} · ${row.species} 填写非负的投料数量。`,`Enter a nonnegative input amount for ${material.name} · ${row.species}.`));break;}
 }
 const inputs=config.materials.filter(m=>diagramCompositionValues(d,m.id).some(value=>Number.isFinite(value)&&value>0)).flatMap(m=>m.inputs).filter(row=>Number.isFinite(row.amount)&&row.amount>0);
 if(!inputs.length)add('compositions',t('当前设置没有实际投料。请给含有物质的 composition 设置大于 0 的份数。','No material is supplied by these settings. Set positive portions for a composition containing material.'));
 else {
  const waters=chosen.filter(s=>s.is_water);
  if(waters.length===1&&!inputs.some(row=>row.species===waters[0].name))add('compositions',t('当前投料不含水溶剂。请加入含正量水溶剂的 composition。','The active inputs contain no water solvent. Include a composition with a positive amount of water solvent.'));
 }
 if(diagramNeedsCharge(d,chosen)&&!chosen.some(s=>s.name===d.charge_balance_species&&s.phase==='aqueous'&&s.charge!==0))add('charge',t('选择用于保持电中性的水相离子。','Choose an aqueous ion to maintain charge balance.'));
 return errors;
}
export function diagramIssue(config:Config,items:readonly SimSpecies[]):string|undefined{return diagramProblems(config,items)[0]?.message;}
