import {t as tr,useLanguage,englishCount,translateMessage} from './i18n';
import {memo,useCallback,useDeferredValue,useMemo,useState,useEffect,useRef} from 'react';
import {FormulaDiagnosticContext,ReactionFormulaInput,formulaField,revealInput} from './ReactionFormulaInput';
import {stageAt} from './reaction-stages';
import type {ScheduleDiagnostic,ScheduleIssueLocation} from './schedule-diagnostics';
import type {ParameterEditLocation} from './schedule-references';
import {Config,SimSpecies,ReactionStageKey,newId} from './simulation-types';
import {LegacySimulationConditions} from './LegacySimulationConditions';
import {ArrowRight,ArrowDown,Trash2,Minus} from 'lucide-react';
import {ReactionConditionFields} from './ReactionConditionFields';
import {WaveComposition} from './WaveComposition';
import {toStageConfig} from './reaction-stages';
import {SchedulePreview,type ScheduleSelection} from './SchedulePreview';
import {compileSchedule,migrateSchedule,scheduleDiagnostic,scheduleTargets,type Schedule,type StopRules} from './simulation-schedule';
import {profileFormula,replaceParameterFormula} from './reaction-formula';
import {targetDescription,targetKey} from './simulation-loops';
import {EquilibriumConstraintFields} from './EquilibriumConstraintFields';
import {removeConstraint} from './equilibrium-constraints';
import {atPoint,pointSetting,isLegacyPoint,setPointSetting,resetPointSetting,inheritedPointRule} from './local-point-settings';
import {LocalOverrideEditor} from './LocalOverrideEditor';
import './wave-editor.css';
import './wave-layout.css';
const DeferredPreview=memo(SchedulePreview);
export {NumberField,RouteEditor} from './LegacySimulationConditions';
type Props={config:Config;patch:(value:Partial<Config>)=>void;items:SimSpecies[];disabled:boolean;onError:(e:string)=>void;onMaterials?:()=>void;editParameter?:ParameterEditLocation & {serial:number};diagnostic?:ScheduleDiagnostic;locateDiagnostic?:number};

export function SimulationConditions(props:Props){
 useLanguage();const {config,patch,items,disabled,onMaterials}=props;
 const workspace=useRef<HTMLFieldSetElement>(null),[pendingFocus,setPendingFocus]=useState<ScheduleIssueLocation>();
 useEffect(()=>{if(!pendingFocus)return;const field=formulaField(workspace.current,pendingFocus);if(field)revealInput(field);setPendingFocus(undefined);},[pendingFocus]);
 useEffect(()=>{const location=props.diagnostic?.location;if(!props.locateDiagnostic||!location)return;
  if(!formulaField(workspace.current,location)&&location.kind==='parameter'){if(location.overrideId){setRetainedId(location.overrideId);setLocalId('');}else setLocalId('point');setSelected({inner:location.inner,outer:location.outer});}
  setPendingFocus(location);
 },[props.locateDiagnostic]);
 const [selected,setSelected]=useState<ScheduleSelection>({inner:0,outer:0}),[localId,setLocalId]=useState('');
 useEffect(()=>{if(props.editParameter){setLocalId('');setRetainedId(props.editParameter.overrideId||'');const scope=config.schedule?.overrides.find(o=>o.id===props.editParameter!.overrideId);if(scope)setSelected({inner:scope.positions.start-1,outer:scope.rounds.start-1});Array.from(document.querySelectorAll('[data-setting-id]')).find(el=>el.getAttribute('data-setting-id')===props.editParameter!.settingId)?.scrollIntoView?.({block:'center'});}},[props.editParameter]);
 const [retainedId,setRetainedId]=useState('');
 const selectPreview=useCallback((inner:number,outer:number)=>{setSelected({inner,outer});setLocalId('');setRetainedId('');},[]);
 const editRetained=useCallback((id:string)=>{setRetainedId(id);setLocalId('');},[]);
 const adjust=useCallback((inner:number,outer:number)=>{setRetainedId('');setLocalId('point');setSelected({inner,outer});},[]);
 const effective=useMemo(()=>{const schedule=migrateSchedule(config);if(!schedule)return null;return toStageConfig(schedule===config.schedule&&!config.loops?config:{...config,schedule,loops:undefined});},[config]);
 const [editingStop,setEditingStop]=useState<keyof StopRules>();
 const [newStage,setNewStage]=useState<ReactionStageKey>();
 useEffect(()=>{
  if(!newStage)return;
  const section=workspace.current?.querySelector<HTMLElement>(`.wave-step[aria-label="${newStage}"]`);
  section?.scrollIntoView?.({block:'nearest'});
  section?.focus({preventScroll:true});
  setNewStage(undefined);
 },[newStage]);
 const deferred=useDeferredValue(effective),updating=effective!==deferred;
 if(!effective?.schedule)return <FormulaDiagnosticContext.Provider value={props.diagnostic&&{...props.diagnostic,message:translateMessage(props.diagnostic.message)}}><LegacySimulationConditions {...props} workspaceRef={workspace}/></FormulaDiagnosticContext.Provider>;
 const schedule=effective.schedule;let reviewedPlan;try{if(deferred?.schedule)reviewedPlan=compileSchedule(deferred);}catch{}
 const plan=updating?undefined:reviewedPlan;
 const counts=reviewedPlan?.counts??{inner:schedule.positions,outer:schedule.rounds,total:NaN};
 const {inner,outer}=selected;
 const apply=(value:Partial<Config>)=>patch({schedule,loops:undefined,reaction_stages:effective.reaction_stages,...value});
 const update=(next:Schedule)=>apply({schedule:next});
 const stopText=(kind:keyof StopRules)=>schedule.stop?.[kind]??`${kind==='rounds'?'N':'i'} = ${(kind==='rounds'?schedule.rounds:schedule.positions)-1}`;
 const stop=(kind:keyof StopRules,expression:string)=>update({...schedule,stop:{...schedule.stop,[kind]:expression}});
 // Keep non-trivial rules visible even if they stop on the very first point.
 // A temporary zero while editing must not unmount the active input.
 const expanded=(kind:keyof StopRules)=>editingStop===kind||
  !(kind==='rounds'?/^\s*N\s*={1,2}\s*0\s*$/:/^\s*i\s*={1,2}\s*0\s*$/).test(stopText(kind));
 const multiple=expanded('rounds');
 const visibleStages:ReactionStageKey[]=['first_start'];
 if(expanded('first'))visibleStages.push('first_following');
 if(multiple)visibleStages.push('later_start');
 if(multiple&&expanded('later'))visibleStages.push('later_following');
 const single=visibleStages.length===1;
 const editStop=(kind:keyof StopRules)=>({
  value:stopText(kind),
  onChange:(e:React.ChangeEvent<HTMLInputElement>)=>{setEditingStop(kind);stop(kind,e.target.value);},
  onBlur:()=>setEditingStop(undefined),
 });
 const extend=(kind:keyof StopRules)=>{
  stop(kind,kind==='rounds'?'N = 1':'i = 1');
  setNewStage(kind==='rounds'?'later_start':`${kind}_following`);
 };
 // A shortcut can reverse the default extension. Never replace a custom stop
 // expression just to collapse its editor.
 const reduce=(kind:keyof StopRules)=>{
  const rounds=kind==='rounds',variable=rounds?'N':'i';
  if(stopText(kind)!==`${variable} = 1`)return null;
  return <button type="button" className="text-btn wave-reduce" onClick={()=>{
   setEditingStop(undefined);
   stop(kind,`${variable} = 0`);
   setNewStage(kind==='later'?'later_start':'first_start');
  }}><Minus size={13}/>{rounds?tr('仅首轮','First round only'):tr('仅第一步','First step only')}</button>;
 };
 const issue=(!updating?scheduleDiagnostic(effective):undefined)??(props.diagnostic&&{...props.diagnostic,message:translateMessage(props.diagnostic.message)}),extra=[...schedule.parameters.filter(s=>!['temperature','pressure','route_fraction'].includes(s.target.kind)),...(effective.equilibrium_constraints||[]).filter(c=>!schedule.parameters.some(s=>s.target.kind==='equilibrium_constraint'&&s.target.constraint_id===c.id)).map(c=>({id:`base-${c.id}`,target:{kind:'equilibrium_constraint' as const,constraint_id:c.id},value:{mode:'fixed' as const,value:c.value}}))];
 const available=scheduleTargets(effective).filter(s=>s.target.kind==='material_amount'&&!extra.some(e=>targetKey(e.target)===targetKey(s.target)));
 const add=(key:string)=>{if(key==='ph'||key==='fugacity'){const id=newId(),row=key==='ph'?{id,kind:'ph' as const,value:7,titrant:'',exchange:'add_only' as const}:{id,kind:'fugacity' as const,value:1,species:''};apply({equilibrium_constraints:[...(effective.equilibrium_constraints||[]),row],schedule:{...schedule,parameters:[...schedule.parameters,{id:newId(),target:{kind:'equilibrium_constraint',constraint_id:id},value:{mode:'fixed',value:row.value}}]}});}else{const row=available.find(r=>targetKey(r.target)===key);if(row)update({...schedule,parameters:[...schedule.parameters,{id:newId(),target:row.target,value:{mode:'fixed',value:row.value}}]});}};
 const local=!!localId;
 const localTargets=[...(['temperature','pressure'] as const).map(kind=>({kind})),...schedule.overrides.filter(o=>atPoint(o,inner,outer)&&(o.point||isLegacyPoint(o)||o.id===localId)).flatMap(o=>o.parameters.map(p=>p.target))].filter((target,index,all)=>all.findIndex(t=>targetKey(t)===targetKey(target))===index);
 const localFields=localTargets.map(target=>{
  const {setting,scope}=pointSetting(schedule,target,inner,outer),base=targetDescription(target,effective);
  return {target,scope,setting:setting??{id:`inherited-${targetKey(target)}`,target,value:{mode:'fixed' as const,value:base.value}},changed:!!scope&&(scope.point||isLegacyPoint(scope))};
 });
 const editLocal=(target:typeof localTargets[number],expression:string)=>update(setPointSetting(schedule,target,inner,outer,{mode:'expression',expression}));
 const stepCount=(wave:'first'|'later')=>{
  if(!plan)return '—';
  const lengths=wave==='first'?plan.lengths.slice(0,1):plan.lengths.slice(1);if(!lengths.length)return '—';
  const min=Math.min(...lengths),max=Math.max(...lengths),range=min===max?String(min):`${min}–${max}`;
  return wave==='first'?tr(`${range} 步`,englishCount(min,'step')):tr(`${range} 步 / 轮`,`${min===max?englishCount(min,'step'):`${range} steps`} / round`);
 };
 const locateIssue=()=>{
  const location=issue?.location;if(!location)return;
  if(!formulaField(workspace.current,location)&&location.kind==='parameter'&&location.overrideId){setRetainedId(location.overrideId);setLocalId('');setSelected({inner:location.inner,outer:location.outer});}
  setPendingFocus(location);
 };
 return <FormulaDiagnosticContext.Provider value={issue}><fieldset ref={workspace} className="sim-process-page wave-workspace" data-kind={single?"single":multiple?"rounds":"path"} disabled={disabled}>
  <header className="wave-workspace-header">
   <h2>{single?tr('单点平衡','Single equilibrium'):multiple?tr('多轮反应','Multiple rounds'):tr('反应路径','Reaction path')}</h2>
   {onMaterials&&<button type="button" className="text-btn" onClick={onMaterials}>{tr('编辑 Composition','Edit compositions')}</button>}
  </header>
  <div className="wave-layout"><div className="wave-definition">
   {(['first','later'] as const).map(wave=>{
    if(wave==='later'&&!multiple)return null;
    const path=expanded(wave);
    const title=wave==='first'?tr('首轮反应','First round'):tr('后续轮次','Subsequent rounds');
    return <section className="wave-block" key={wave} aria-label={title}>
     {multiple&&<header className="wave-heading">
      <div>{wave==='later'&&<ArrowDown size={18}/>}<h3>{title}</h3><code>{wave==='first'?'N = 0':'N ≥ 1'}</code></div>
      {wave==='later'&&reduce('rounds')}
      {wave==='later'&&!updating&&counts.outer===1&&<small>{tr('当前只计算首轮','Only the first round is currently calculated')}</small>}
     </header>}
     <div className="wave-step-pair">{(['start','following'] as const).map(step=>{
      if(step==='following'&&!path)return null;
      const stage=`${wave}_${step}` as ReactionStageKey;
      return <section className="wave-step" key={step} aria-label={stage} tabIndex={-1}>
       {path&&<header><h4>{step==='start'?tr('第一步','Initial step'):<><ArrowRight size={16}/>{tr('后续每一步','Each following step')}</>}</h4><code>{step==='start'?'i = 0':'i ≥ 1'}</code>{step==='following'&&reduce(wave)}</header>}
       <ReactionConditionFields config={effective} stage={stage} onChange={update}/>
       <WaveComposition config={effective} stage={stage} items={items} onChange={apply} analysis={{counts,pending:updating,plan}} visibleStages={visibleStages}/>
      </section>;
     })}</div>
     {path&&<label className="wave-stop">
      <span>{multiple?tr('本轮何时结束','End this round when'):tr('路径何时结束','End the path when')}</span>
      <ReactionFormulaInput reference={{stop:wave}} help={{kind:'stop',stage:wave==='first'?'first_following':'later_following'}} aria-label={`${wave} ${tr('结束条件','end condition')}`} {...editStop(wave)}/>
      <small>{stepCount(wave)}</small>
     </label>}
     {(!path||!multiple)&&<div className="wave-extend">
      {!path&&<button className="text-btn" type="button" data-add-step={wave} onClick={()=>extend(wave)}><ArrowRight size={15}/>{tr('添加一步','Add step')}</button>}
      {!multiple&&<button className="text-btn" type="button" data-add-round onClick={()=>extend('rounds')}><ArrowDown size={15}/>{tr('增加一轮','Add round')}</button>}
     </div>}
    </section>;
   })}
   {multiple&&<label className="wave-stop wave-finish">
    <span>{tr('整个模拟何时结束','Finish the simulation when')}</span>
    <ReactionFormulaInput reference={{stop:'rounds'}} help={{kind:'completion'}} aria-label={tr('模拟结束条件','Simulation completion condition')} {...editStop('rounds')}/>
    <small>{plan?tr(`共 ${counts.outer} 轮 · ${counts.total} 次平衡`,`${englishCount(counts.outer,'round')} · ${englishCount(counts.total,'equilibrium','equilibria')}`):'—'}</small>
   </label>}
   {(extra.length>0||effective.equilibrium_constraints?.length)&&<section className="wave-extra"><h3>{tr('其他指定条件','Additional specified conditions')}</h3>{extra.map(setting=>{const description=targetDescription(setting.target,effective),constraint=setting.target.kind==='equilibrium_constraint'?effective.equilibrium_constraints?.find(c=>c.id===(setting.target as {constraint_id:string}).constraint_id):undefined;return <div className="wave-extra-item" id={`schedule-setting-${setting.id}`} data-setting-id={setting.id} key={setting.id}><label><span>{description.label}{description.unit?` / ${description.unit}`:''}</span><ReactionFormulaInput reference={{target:setting.target,settingIds:[setting.id]}} help={{kind:'value'}} aria-label={`${description.label} ${tr('数值或公式','value or expression')}`} value={profileFormula(setting.value).replace(/\bV\b/g,'X').replace(/\bR\b/g,'Xr')} onChange={e=>update(setting.id.startsWith('base-')?{...schedule,parameters:[...schedule.parameters,{...setting,id:newId(),value:{mode:'expression',expression:e.target.value}}]}:replaceParameterFormula(schedule,setting.id,e.target.value))}/></label><button type="button" className="sim-icon-btn" aria-label={tr('移除此条件','Remove this condition')} onClick={()=>constraint?apply(removeConstraint(effective,constraint.id)):update({...schedule,parameters:schedule.parameters.filter(s=>s.id!==setting.id)})}><Trash2 size={14}/></button>{constraint&&<EquilibriumConstraintFields row={constraint} items={items} positions={counts.inner} rounds={counts.outer} lengths={plan?.lengths} pending={updating} onChange={row=>apply({equilibrium_constraints:effective.equilibrium_constraints?.map(c=>c.id===row.id?row:c)})}/>}</div>;})}</section>}
   <label className="wave-add-condition"><select aria-label={tr('添加指定条件','Add a specified condition')} value="" onChange={e=>add(e.target.value)}><option value="">{tr('＋ 添加指定条件','＋ Add a specified condition')}</option><option value="ph">{tr('指定 pH','Specify pH')}</option><option value="fugacity">{tr('指定气体逸度','Specify gas fugacity')}</option><optgroup label={tr('Composition 中的含量','Composition contents')}>{available.map(row=><option key={targetKey(row.target)} value={targetKey(row.target)}>{row.label}</option>)}</optgroup></select></label>
  {issue&&<div className="wave-issue" role="status"><span>{issue.message}</span>{issue.location&&<button type="button" className="text-btn" onClick={locateIssue}>{tr('定位到输入','Go to input')} <ArrowRight size={14}/></button>}</div>}
  </div><div className="wave-preview">{updating&&<p className="wave-preview-pending" role="status">{tr('预览更新中，暂时显示上次完成的设置。','Updating preview; the previous settings are shown until it is ready.')}</p>}<fieldset className="wave-preview-content" disabled={updating} aria-busy={updating} {...(updating?{inert:''}:{})}><DeferredPreview config={deferred??effective} items={items} selected={selected} onSelect={selectPreview} onAdjust={adjust} onEditOverride={editRetained} onLocateIssue={issue?.location?locateIssue:undefined}/></fieldset>{retainedId&&<LocalOverrideEditor config={effective} id={retainedId} onChange={update} onClose={()=>setRetainedId('')}/>} {local&&<section className="wave-local" aria-label={tr('此点单独设置','Local point conditions')}>
   <h3>{tr(`单独设置 · 第 ${outer+1} 轮，位置 ${inner+1}`,`Local conditions · round ${outer+1}, position ${inner+1}`)}</h3>
   {plan&&!plan.active(inner,outer)&&<p className="wave-local-note">{tr('本次不经过此位置，修改会保留在原位置。','This position is outside the current run. Edits remain at their original position.')}</p>}
   {localFields.map(({target,scope,setting,changed})=>{const description=targetDescription(target,effective),stage=stageAt(inner,outer),source=inheritedPointRule(schedule,target,inner,outer);return <div className="wave-local-field" key={targetKey(target)} data-state={changed?'modified':'inherited'}>
    <label><span className="wave-local-label"><span>{description.label}{description.unit?` / ${description.unit}`:''}</span><small>{changed?tr('本点修改','Modified here'):tr('沿用规则','Inherited rule')}</small></span>
     <ReactionFormulaInput reference={{target,settingIds:[setting.id],overrideId:scope?.id}} help={{kind:target.kind==='temperature'?'temperature':target.kind==='pressure'?'pressure':'value',stage}} aria-label={`${description.label} ${tr('本点数值或公式','value or expression at this point')}`} value={profileFormula(setting.value,stage,scope).replace(/\bV\b/g,target.kind==='temperature'?'T':target.kind==='pressure'?'P':'X').replace(/\bR\b/g,target.kind==='temperature'?'Tr':target.kind==='pressure'?'Pr':'Xr')} onChange={e=>editLocal(target,e.target.value)}/>
    </label>
    {changed&&scope&&<button type="button" className="text-btn wave-local-reset" aria-label={`${scope.point?tr('恢复沿用','Restore inherited rule'):tr('恢复通常规则','Use general rule')} · ${description.label}`} onClick={e=>{const field=e.currentTarget.closest('.wave-local-field')?.querySelector('input');update(resetPointSetting(schedule,scope.id,target));field?.focus();}}>{scope.point?tr('恢复沿用','Restore inherited rule'):tr('恢复通常规则','Use general rule')}</button>}
    <div className="wave-local-source"><span>{changed?tr('恢复后沿用','Inherits after reset'):tr('沿用','Inherits from')}</span>{source.location&&(!source.scope||['temperature','pressure','route_fraction'].includes(target.kind))?<button type="button" className="text-btn" onClick={()=>{const field=formulaField(workspace.current,source.location);if(field)revealInput(field);}}>{source.label} <ArrowRight size={12}/></button>:<span>{source.setting?source.label:tr('默认值','Default value')} · <code>{source.setting?profileFormula(source.setting.value,stage,source.scope):description.value}</code></span>}</div>
   </div>;})}
   <p className="wave-local-note">{tr('仅本点修改会覆盖已有规则；恢复沿用后，继续随原规则变化。','Only edits at this point override existing rules. Restoring a rule keeps this point linked to it.')}</p>
   <select aria-label={tr('选择要单独修改的参数','Choose a parameter for this point')} value="" onChange={e=>{const row=scheduleTargets(effective).find(r=>targetKey(r.target)===e.target.value);if(row)update(setPointSetting(schedule,row.target,inner,outer,{mode:'fixed',value:plan?.active(inner,outer)?plan.valueAt(row.target,inner,outer,row.value):row.value}));}}><option value="">{tr('＋ 添加本点条件','＋ Add a condition at this point')}</option>{scheduleTargets(effective).filter(row=>!localFields.some(p=>targetKey(p.target)===targetKey(row.target))).map(row=><option key={targetKey(row.target)} value={targetKey(row.target)}>{row.label}</option>)}</select>
  </section>}</div></div>
 </fieldset></FormulaDiagnosticContext.Provider>;
}
