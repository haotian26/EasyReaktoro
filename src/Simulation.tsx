import {ProjectEditor} from './StudyProject';
import {HistoryGroups} from './HistoryGroups';
import {t as tr,useLanguage,translateMessage} from './i18n';
import type {ParameterEditLocation} from './schedule-references';
import {defaultSchedule} from './simulation-schedule';
import {invoke} from '@tauri-apps/api/core';
import {lazy,Suspense,useCallback,useDeferredValue,useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {open,save} from '@tauri-apps/plugin-dialog';
import {ArrowRight,Atom,SlidersHorizontal,Check,ChevronUp,Code2,Info,FolderOpen,ChevronDown,History,Plus,Copy,PanelsTopLeft,Play,Save,FileOutput,Square,X,Undo2,Redo2,RotateCcw,Trash2} from 'lucide-react';
import {Config,DatabaseSummary,DEFAULT_CONFIG,basicAqueousSpecies,JobStatus,PHASE_LABELS,readConfig,SimSpecies} from './simulation-types';
import {encodeDraft} from './draft-json';
import type {ScheduleDiagnostic} from './schedule-diagnostics';
import {simulationCall,simulationError,simulationDiagnostic} from './simulation-api';
import {SimulationSpecies,SimulationMaterials} from './SimulationSpecies';
import {SimulationConditions} from './SimulationConditions';
import {SimulationActivity} from './SimulationActivity';
import {SimulationResults} from './SimulationResults';
import {ConfirmDialog} from './ConfirmDialog';
import {ResultDestinationDialog,type ResultDestination,type DestinationChoice} from './ResultDestinationDialog';
import {shouldUndoSimulation,useSimulationUndo} from './use-simulation-undo';
import {HelpTip} from './HelpTip';
import {setupSteps,supportsPhreeqc} from './simulation-guidance';
import {useSimulationHistory} from './use-simulation-history';
import {HistoryDatabase,HistoryEntry,historyEmptyTrash,historyList} from './simulation-history';
import {RunComparison} from './RunComparison';
import {ResultHistory} from './ResultHistory';
import {historyDate,ResultHistoryEntry,useResultHistory} from './result-history';
import {defaultLoops,loopCounts} from './simulation-loops';
import {ResultPreferences,SimulationPreferences,SIMULATION_DEFAULTS,RESULT_DEFAULTS} from './workbench-preferences';
import {CodeContextChanged,CodeSyncError,useSimulationCode} from './use-simulation-code';
import './simulation.css';
import {PredominanceSettings} from './PredominanceSettings';
import {defaultDiagram,diagramProblems} from './simulation-diagram';
import './simulation-code.css';
import './sim-navigation.css';
const SimulationCode=lazy(()=>import('./SimulationCode'));
export {simulationCall,simulationError} from './simulation-api';
import type {Group} from './species-library';
type Props={requestNewSimulation?:number;groups?:Group[];autoSave?:boolean;onHistoryDatabase?:(db:HistoryDatabase)=>void;summary:DatabaseSummary|null;runtime:{available:boolean;version?:string};onDatabases:()=>void;onRuntime?:()=>void;onRunningChange?:(value:boolean)=>void;exportDirectory?:string;view?:'simulation'|'results';visible?:boolean;onViewChange?:(view:'simulation'|'results')=>void;toolbar?:HTMLElement|null;theme?:'light'|'dark'|'system'};
export default function Simulation({requestNewSimulation,groups,summary,runtime,onDatabases,onRuntime,onRunningChange,exportDirectory,view:externalView,visible=true,onViewChange,toolbar,theme='system',onHistoryDatabase,autoSave=true}:Props){
 useLanguage();
  const [parameterEdit,setParameterEdit]=useState<(ParameterEditLocation&{serial:number})>();
  const editParameter=(location:ParameterEditLocation)=>{setParameterEdit(old=>({...location,serial:(old?.serial||0)+1}));setTab('conditions');};
  const noticeKind=useRef<'validation'|'general'>('general');
  const setNotice=(text:string,kind:'validation'|'general'='general')=>{noticeKind.current=kind;setNoticeText(text);};
  const [config,setConfig]=useState<Config>(()=>structuredClone(DEFAULT_CONFIG)),[items,setItems]=useState<SimSpecies[]>([]),[sourceKey,setSourceKey]=useState(''),[tab,setTab]=useState('species'),[error,setErrorText]=useState(''),[notice,setNoticeText]=useState(''),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[job,setJob]=useState<JobStatus|null>(null),[revision,setRevision]=useState(0),[draftEpoch,setDraftEpoch]=useState(0),[saved,setSaved]=useState(true);
  const [backendFailure,setBackendFailure]=useState<{diagnostic:ScheduleDiagnostic;config:string}>(),[locateDiagnostic,setLocateDiagnostic]=useState(0);
  const configSignature=useMemo(()=>JSON.stringify(encodeDraft(config)),[config]);
  const backendDiagnostic=backendFailure?.config===configSignature?backendFailure.diagnostic:undefined;
  const setBackendDiagnostic=(diagnostic:ScheduleDiagnostic|undefined)=>setBackendFailure(diagnostic?{diagnostic,config:JSON.stringify(encodeDraft(configRef.current))}:undefined);
  const startedConfig=useRef<{jobId:string;config:string;storageKey:string}>();
  const setError=useCallback((text:string)=>{setErrorText(text);setBackendFailure(undefined);},[]);
  const locateBackendIssue=async()=>{if(code.mode==='code')await code.showUI();setTab('conditions');changeView('simulation');setLocateDiagnostic(n=>n+1);};
  const [destination,setDestination]=useState<ResultDestination|null>(null);
  const destinationAnswer=useRef<((value:DestinationChoice)=>void)|null>(null);
  const [emptyTrashIds,setEmptyTrashIds]=useState<string[]|null>(null),[deleteEntry,setDeleteEntry]=useState<HistoryEntry|null>(null),[trashView,setTrashView]=useState(false),[trashEntries,setTrashEntries]=useState<HistoryEntry[]>([]),[saveQuestion,setSaveQuestion]=useState(false),[missingSaveQuestion,setMissingSaveQuestion]=useState(false),[saveFailed,setSaveFailed]=useState(false);
  const pendingResult=useRef<{key:string;path:string}|null>(null),fileMenu=useRef<HTMLDetailsElement>(null),historyPanel=useRef<HTMLElement>(null);
  useEffect(()=>{const close=(e:PointerEvent)=>{if(!fileMenu.current?.contains(e.target as Node))fileMenu.current?.removeAttribute('open');};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[]);
  const saveAnswer=useRef<((value:'save'|'discard'|'cancel')=>void)|null>(null);
  const [projectOpen,setProjectOpen]=useState(false);
  const [reviewOpen,setReviewOpen]=useState(false),[historyOpen,setHistoryOpen]=useState(false),[historySearch,setHistorySearch]=useState('');
  useEffect(()=>{const show=()=>{setHistoryOpen(true);(window as any).__easyreaktoroShowSimulationHistory=false;};if((window as any).__easyreaktoroShowSimulationHistory)show();window.addEventListener('easyreaktoro:simulation-history',show);return()=>window.removeEventListener('easyreaktoro:simulation-history',show);},[]);
  const [resultHistoryOpen,setResultHistoryOpen]=useState(false),[resultOpenRequest,setResultOpenRequest]=useState(0);
  const [comparePaths,setComparePaths]=useState<string[]>();
  useEffect(()=>{if(!visible||externalView==='simulation')setComparePaths(undefined);},[visible,externalView]);
  const resultsHistory=useResultHistory(job,resultHistoryOpen);
  const [workspaceRequest,setWorkspaceRequest]=useState<{id:number;path:string}|null>(null),[externalResult,setExternalResult]=useState<{name:string;path?:string}|null>(null);
  const workspaceSerial=useRef(0);
  const [localView,setLocalView]=useState<'simulation'|'results'>('simulation');
  const view=externalView || localView,isResults=view==='results';
  const changeView=(next:'simulation'|'results')=>{if(next!==view)setNotice('');onViewChange?onViewChange(next):setLocalView(next);};
  const lock=useRef(false),configRef=useRef(config);configRef.current=config;
  const active=busy || job?.status==='running',handleId=summary?.handle_id;
  const defaults=()=>{const preferences=SIMULATION_DEFAULTS;const next=structuredClone(DEFAULT_CONFIG);next.points[0].temperature_c=preferences.temperature_c;next.points[0].pressure_bar=preferences.pressure_bar;next.activity_model=preferences.activity_model==='auto'?(summary?.group==='PHREEQC'?'phreeqc':'nacl_edh'):preferences.activity_model;next.gas_model=preferences.gas_model;next.allow_database_defaults=preferences.allow_database_defaults;next.allow_recorded_assignments=preferences.allow_recorded_assignments;next.species=preferences.select_basics?basicAqueousSpecies(items):[];next.schedule=defaultSchedule(next.points[0]);return next;};
  const history=useSimulationHistory(summary,!!handleId&&!loading&&sourceKey===handleId,setConfig,defaults,setError,onHistoryDatabase);
  const storageKey=history.key,code=useSimulationCode(config,setConfig,storageKey,history.ready,setError,items);
  useEffect(()=>{const panel=historyPanel.current;if(historyOpen&&!deleteEntry&&!emptyTrashIds&&!saveQuestion&&panel&&!panel.contains(document.activeElement))panel.querySelector<HTMLButtonElement>('button')?.focus();},[historyOpen,history.entries,trashEntries,trashView,busy,deleteEntry,emptyTrashIds,saveQuestion]);
  const undo=useSimulationUndo(storageKey,history.ready&&code.ready,{config,editor:code.snapshot()},value=>{setConfig(value.config);code.restoreSnapshot(value.editor);setError('');});
  const saveTimer=useRef<ReturnType<typeof setTimeout>>(),saveVersion=useRef(0),saveContext=useRef('');saveContext.current=storageKey;
  const persist=async(resultPath?:string)=>{
    clearTimeout(saveTimer.current);
    if(!history.ready||!code.ready)throw new Error(tr("模拟正在载入，请稍后保存。", "The simulation is loading. Please wait before saving."));
    const version=saveVersion.current,key=storageKey;
    if(resultPath)pendingResult.current={key,path:resultPath};
    const submittedResult=pendingResult.current?.key===key?pendingResult.current:null;
    try{
      await history.persist(configRef.current,code.snapshot(),submittedResult?.path);
      if(submittedResult&&pendingResult.current===submittedResult)pendingResult.current=null;
      if(saveContext.current===key){setSaveFailed(false);if(version===saveVersion.current&&pendingResult.current?.key!==key)setSaved(true);}
    }catch(e){if(saveContext.current===key){setSaved(false);setSaveFailed(true);}throw e;}
  };
  useEffect(()=>{setSaveFailed(false);setParameterEdit(undefined);},[storageKey]);
  const persistRef=useRef(persist);persistRef.current=persist;
  useEffect(()=>{if(!history.ready||!code.ready)return;saveVersion.current++;const unchanged=history.isSaved(config,code.snapshot())&&pendingResult.current?.key!==storageKey;setSaved(unchanged);if(autoSave&&!unchanged)saveTimer.current=setTimeout(()=>{persistRef.current().catch(e=>{setSaved(false);setError(tr("自动保存失败：", "Autosave failed: ")+simulationError(e));});},350);return()=>clearTimeout(saveTimer.current);},[autoSave,config,code.document,code.mode,code.dirty,code.ready,history.key,history.ready]);
  const revertSaved=()=>{clearTimeout(saveTimer.current);const doc=history.checkpoint();if(doc){configRef.current=doc.config;setConfig(doc.config);code.restoreSnapshot(doc.code_editor);setSaved(true);setNotice(tr("已恢复到上次保存；仍可用撤销返回。", "Restored the last saved version. You can still undo this."));}};
  const ensureSaved=async()=>{if(!history.ready||!code.ready||(history.isSaved(configRef.current,code.snapshot())&&pendingResult.current?.key!==storageKey))return true;if(history.missing){if(saveAnswer.current)return false;clearTimeout(saveTimer.current);setMissingSaveQuestion(true);const choice=await new Promise<'save'|'discard'|'cancel'>(resolve=>{saveAnswer.current=resolve;});saveAnswer.current=null;setMissingSaveQuestion(false);if(choice==='cancel')return false;if(choice==='save')await history.create({...configRef.current},code.snapshot());if(pendingResult.current?.key===storageKey)pendingResult.current=null;setSaveFailed(false);return true;}if(autoSave){await persistRef.current();return true;}if(saveAnswer.current)return false;setSaveQuestion(true);const answer=await new Promise<'save'|'discard'|'cancel'>(resolve=>{saveAnswer.current=resolve;});saveAnswer.current=null;setSaveQuestion(false);if(answer==='cancel')return false;if(answer==='save')await persistRef.current();else{if(pendingResult.current?.key===storageKey)pendingResult.current=null;setSaveFailed(false);revertSaved();}return true;};
  const ensureSavedRef=useRef(ensureSaved);ensureSavedRef.current=ensureSaved;
  useEffect(()=>{const fn=()=>ensureSavedRef.current();(window as any).__easyreaktoroFlushSimulation=fn;return()=>{if((window as any).__easyreaktoroFlushSimulation===fn)delete (window as any).__easyreaktoroFlushSimulation;};},[]);
  const removeHistory=(entry:HistoryEntry,permanent=false)=>operation(async()=>{if(!await ensureSaved())return;if(entry.id===history.document?.id){const other=history.entries.find(e=>e.id!==entry.id&&JSON.stringify(e.database)===JSON.stringify(entry.database));if(other)await history.open(other);else await history.create(defaults());setJob(null);setDraftEpoch(n=>n+1);}await history.move(entry.id,permanent?'delete':'trash');setTrashEntries((await historyList(true)).entries);setDeleteEntry(null);setNotice(permanent?tr("模拟设置文件已从本机删除。计算结果文件保留。", "The simulation settings file was deleted from this computer. Result files were kept."):tr("已移入最近删除，可在历史中恢复；计算结果文件保留。", "Moved to Recently Deleted. You can restore it from history; result files were kept."));});
  const emptyTrash=()=>operation(async()=>{if(!emptyTrashIds)return;const ids=emptyTrashIds;try{const count=await historyEmptyTrash(ids);setEmptyTrashIds(null);setNotice(tr(`已删除 ${count} 份模拟设置与代码。计算结果文件保留。`, `Deleted ${count} simulation settings and code files. Result files were kept.`));}finally{setTrashEntries((await historyList(true)).entries);}});
  const restoreHistory=(entry:HistoryEntry)=>operation(async()=>{await history.move(entry.id,'restore');setTrashEntries((await historyList(true)).entries);setNotice(tr("模拟已恢复到历史列表。", "The simulation has been restored to history."));});
  const createSimulation=(duplicate=false)=>operation(async()=>{if(!(duplicate&&history.missing)&&!await ensureSaved())return;await history.create(duplicate?{...structuredClone(configRef.current),name:configRef.current.name+tr(" · 副本", " · Copy")}:defaults(),duplicate?code.snapshot():undefined);setJob(null);setTab('species');setDraftEpoch(n=>n+1);setHistoryOpen(false);changeView('simulation');setNotice(duplicate?tr("已复制为独立模拟。", "Created an independent copy of the simulation."):tr("已新建模拟，之前的模拟保留在历史中。", "Created a new simulation. The previous simulation remains in history."));});
  const selectHistory=(entry:HistoryEntry)=>operation(async()=>{if(!await ensureSaved())return;await history.open(entry);setNotice('');setJob(null);if(entry.last_result){try{const result=await simulationCall<JobStatus>('open_run',{path:entry.last_result});setJob(result);remember(result);}catch(e){setError(tr("模拟已恢复，但计算结果未能打开：", "The simulation was restored, but its results could not be opened: ")+simulationError(e));}}setHistoryOpen(false);setDraftEpoch(n=>n+1);setTab('species');changeView('simulation');});
  const remember=(next:JobStatus)=>{void resultsHistory.remember(next);};
  useEffect(()=>{onRunningChange?.(!!active);},[active,onRunningChange]);
  useEffect(()=>{const changed=()=>setRevision(n=>n+1);window.addEventListener('easyreaktoro:species-mutated',changed);return()=>window.removeEventListener('easyreaktoro:species-mutated',changed);},[]);
  useEffect(()=>{
    let cancelled=false;setItems([]);setLoading(!!handleId);
    if(!handleId){setSourceKey('');return;}
    simulationCall<{items:SimSpecies[]}>('catalog',{handle_id:handleId}).then(result=>{
      if(cancelled)return;setItems(result.items || []);setError('');
      setSourceKey(handleId);
    }).catch(e=>{if(!cancelled)setError(simulationError(e));}).finally(()=>{if(!cancelled)setLoading(false);});
    return()=>{cancelled=true;};
  },[handleId,revision,summary?.dirty]);
  useEffect(()=>{
    if(!job || job.status!=='running')return;
    let disposed=false;let timer:ReturnType<typeof setTimeout>;
    const jobId=job.job_id;
    async function poll(){
      try{
        const next=await simulationCall<JobStatus>('status',{job_id:jobId});
        if(disposed)return;
        if(next?.job_id!==jobId||typeof next.output_path!=='string'||!next.output_path||
           !['running','completed','failed','cancelled','interrupted'].includes(next.status)){
          throw new Error(tr("计算状态信息不完整，请重新打开已保存的结果。","Incomplete calculation status. Reopen the saved results."));
        }
        setJob(next);
        if(next.status==='running')timer=setTimeout(poll,1200);
      }catch(e){
        if(!disposed)setJob(prev=>prev?.job_id===jobId?{...prev,status:'interrupted',diagnostic:simulationError(e),message:tr("运行连接中断，可重新打开保存的结果文件夹", "The calculation connection was lost. You can reopen the saved result folder.")}:prev);
      }
    }
    timer=setTimeout(poll,400);return()=>{disposed=true;clearTimeout(timer);};
  },[job?.job_id,job?.status]);
  const patch=(changes:Partial<Config>)=>{setConfig(old=>({...old,...changes}));setError('');};
  useEffect(()=>{if(noticeKind.current==='validation')setNotice('');},[config,code.document,code.dirty]);
  const selected=useMemo(()=>new Set(config.species),[config.species]);
  const counts=useMemo(()=>Object.fromEntries(Object.keys(PHASE_LABELS).map(phase=>[phase,items.filter(x=>x.phase===phase && selected.has(x.name)).length])),[items,selected]);
  const waiting=loading||history.loading||!history.ready||!code.ready;
  const lastNewRequest=useRef<number>();
  useEffect(()=>{
    if(waiting)return;
    const initial=history.initialCreation.current;
    history.initialCreation.current=undefined;
    if(!visible||isResults||requestNewSimulation==null||lastNewRequest.current===requestNewSimulation)return;
    if(active||code.processing||lock.current)return;
    lastNewRequest.current=requestNewSimulation;
    if(initial&&initial===history.document?.id){
      setJob(null);setTab('species');setHistoryOpen(false);
    }else void createSimulation(false);
  },[waiting,requestNewSimulation,visible,isResults,active,code.processing,storageKey]);
  const analysisConfig=useDeferredValue(config),analysisPending=analysisConfig!==config;
  const isDiagram=config.calculation_type==='predominance';
  const missing=config.species.filter(name=>!items.some(x=>x.name===name && !x.disabled)),total=analysisPending?NaN:isDiagram?(config.diagram?.x.count||0)*(config.diagram?.y.count||0):loopCounts(analysisConfig).total;
  const steps=summary?setupSteps(analysisConfig,items,summary):[],firstIssue=analysisPending?undefined:steps.find(s=>s.issue),stepIndex=steps.findIndex(s=>s.id===tab);
  const modelStep=!waiting&&analysisConfig.species.length?steps.find(step=>step.id==='activity'):undefined;
  const nextStep=stepIndex>=0&&stepIndex<2?steps[stepIndex+1]:undefined;
  const disableNavigation=requestNewSimulation!=null&&(waiting||busy);
  const goToStep=(id:string)=>{setTab(id);setReviewOpen(false);};
  async function operation(fn:()=>Promise<void>){if(lock.current)return;fileMenu.current?.removeAttribute('open');lock.current=true;setBusy(true);setError('');try{await fn();}catch(e){if(!(e instanceof CodeContextChanged)){const issue=simulationDiagnostic(e);setError(issue.message);setBackendDiagnostic(issue.location?issue:undefined);}}finally{lock.current=false;setBusy(false);}}
  const load=()=>operation(async()=>{const path=await open({title:tr("载入模拟设置", "Load simulation settings"),multiple:false,filters:[{name:tr("模拟设置", "Simulation settings"),extensions:['json']}]});if(!path || typeof path!=='string')return;const result=await simulationCall('load_settings',{path,handle_id:handleId});const next=readConfig(result.config,{allowDraft:true});if(!await ensureSaved())return;await history.create(next,result.code_editor);setJob(null);setDraftEpoch(n=>n+1);setTab('species');changeView('simulation');const changes=result.database_changes;
    const changed:string[]=changes?.changed??[];
    const labels=changed.slice(0,5).join(', ')+(changed.length>5?'…':'');
    const warning=changed.length
      ? tr(`当前数据库中的以下 species 或计算依赖与保存时不同，或已缺失（共 ${changed.length} 项） ${labels}`, `Changed or missing species and dependencies in the current database (${changed.length}) · ${labels}`)
      : changes?.source||changes?.records
        ? tr("当前数据库与保存时不同，请检查模型与参数。","The database has changed. Review the models and parameters.")
        : changes?.unverified ? tr("此设置没有可核对的数据版本。","These settings have no verifiable database revision.") : '';
    const notice=tr("已从设置文件新建独立模拟，并保存到本机历史。原文件不会被修改；本次使用当前数据库的 species 和热力学参数。", "Created an independent simulation from the settings file and saved it to local history. The original file is unchanged. This simulation uses the species and thermodynamic data in the current database.");
    setNotice([notice,warning].filter(Boolean).join(' '));
  });
  const saveSettings=()=>operation(async()=>{let snapshot=readConfig(configRef.current,{allowDraft:true});if(code.mode==='code'){try{snapshot=await code.resolveConfig();}catch(e){if(!(e instanceof CodeSyncError))throw e;}}const editor=code.snapshot();const path=await save({title:tr("保存模拟设置", "Save simulation settings"),defaultPath:(exportDirectory?exportDirectory.replace(/\/$/,'')+'/':'')+`${config.name.replace(/[\\/]/g,'_')}.ersim.json`,filters:[{name:tr("模拟设置", "Simulation settings"),extensions:['ersim.json']}]});if(!path)return;const result=await simulationCall('save_settings',{handle_id:handleId,path,config:snapshot,code_editor:editor});if(result.success!==true)throw new Error(tr("无法确认设置是否已保存，请检查保存位置后重试。", "Could not confirm that the settings were saved. Check the destination and try again."));setNotice(tr(`设置与代码已保存：${result.output_path}${code.snapshot()?.dirty?'（包含尚未同步的代码，运行前需修正）':''}`, `Settings and code saved: ${result.output_path}${code.snapshot()?.dirty?' (includes code that has not been synchronized; correct it before running)':''}`));});
  const saveSettingsRef=useRef(saveSettings);saveSettingsRef.current=saveSettings;
  const undoRef=useRef(undo);undoRef.current=undo;
  useEffect(()=>{
    if(!visible || isResults || !handleId)return;
    const keydown=(e:KeyboardEvent)=>{if(e.target instanceof Element&&e.target.closest('.modal'))return;if((e.metaKey||e.ctrlKey)&&!e.altKey&&e.key.toLowerCase()==='z'&&!active&&!code.processing){if(shouldUndoSimulation(e)){e.preventDefault();e.shiftKey?undoRef.current.redo():undoRef.current.undo();}}if((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase()==='s'){e.preventDefault();if(!active && !code.processing && !waiting)void (e.shiftKey?saveSettingsRef.current():operation(async()=>{await persistRef.current();setNotice(tr("模拟已保存。", "Simulation saved."));}));}};
    window.addEventListener('keydown',keydown);return()=>window.removeEventListener('keydown',keydown);
  },[visible,isResults,handleId,active,code.processing,waiting]);
  const checkDiagramInputs=()=>{
    if(config.calculation_type!=='predominance'||code.mode!=='ui')return;
    const issue=diagramProblems(config,items)[0];if(!issue)return;
    setTab(issue.field==='species'?'species':issue.field==='materials'?'materials':'conditions');
    requestAnimationFrame(()=>{const el=document.getElementById('diagram-'+issue.field);el?.scrollIntoView?.({block:'center'});(el?.matches('input,select,button')?el:el?.querySelector<HTMLElement>('input,select,button'))?.focus({preventScroll:true});});
    throw new Error(issue.message);
  };
  const validate=()=>operation(async()=>{checkDiagramInputs();const result=await simulationCall('validate',{handle_id:handleId,config:await code.resolveConfig(),code_editor:code.snapshot()});setNotice(tr(`设置检查通过：${result.total} 个平衡点。计算时还会检查物料的电荷、溶剂量和守恒。`, `Settings check passed: ${result.total} equilibrium ${result.total===1?'point':'points'}. Each calculation will also check charge, solvent amount, and material balance.`),'validation');});
  const start=()=>operation(async()=>{
    setBusy(true);onRunningChange?.(true);
    try{
      checkDiagramInputs();
      const snapshot=await code.resolveConfig(),database=handleId,editor=code.snapshot();
      await simulationCall('validate',{handle_id:database,config:snapshot,code_editor:editor});
      const directory=await open({title:tr("选择本次计算的保存位置", "Choose where to save this calculation"),directory:true,multiple:false,defaultPath:resultsHistory.entries[0]?.path?.split('/').slice(0,-1).join('/') || exportDirectory});
      if(!directory || typeof directory!=='string')return;
      let resultName=snapshot.name,overwriteToken:string|undefined;
      for(;;){
        const info=await simulationCall<ResultDestination>('result_destination',{directory,name:resultName});
        if(!info.exists)break;
        setDestination(info);
        const choice=await new Promise<DestinationChoice>(resolve=>{destinationAnswer.current=resolve;});
        destinationAnswer.current=null;setDestination(null);
        if(choice.kind==='cancel')return;
        if(choice.kind==='overwrite'){overwriteToken=info.overwrite_token;break;}
        resultName=choice.name;
      }
      const result=await simulationCall<JobStatus>('start',{handle_id:database,config:snapshot,code_editor:editor,directory,result_name:resultName,overwrite_token:overwriteToken});if(!result.job_id || !result.output_path)throw new Error(tr("计算未能启动，请重试并重新选择保存位置。", "The calculation could not start. Try again and choose a save location."));
      startedConfig.current={jobId:result.job_id,storageKey,config:JSON.stringify(encodeDraft(configRef.current))};
      setWorkspaceRequest(null);setJob(result);setExternalResult(null);remember(result);changeView('results');setNotice('');try{await persist(result.output_path);}catch(e){setError(tr("计算已启动，结果会继续保存；本机模拟历史暂未保存：", "The calculation has started and will continue saving results, but local simulation history could not be saved: ")+simulationError(e));}
    }finally{setBusy(false);}
  });
  const cancel=()=>operation(async()=>{if(job)setJob(await simulationCall<JobStatus>('cancel',{job_id:job.job_id}));});
  const openResults=(existing?:string)=>operation(async()=>{if(job?.status==='running')throw new Error(tr("请先停止当前计算或等待完成，再打开其他结果。", "Stop the current calculation or wait for it to finish before opening other results."));const path=existing || await open({title:tr("打开已保存的计算结果", "Open saved calculation results"),directory:true,multiple:false,defaultPath:resultsHistory.entries[0]?.path || exportDirectory});if(!path || typeof path!=='string')return;const next=await simulationCall<JobStatus>('open_run',{path});setNotice('');setWorkspaceRequest(null);setJob(next);setExternalResult(null);setResultOpenRequest(n=>n+1);remember(next);setResultHistoryOpen(false);setHistoryOpen(false);changeView('results');});
  const openResultEntry=(entry:ResultHistoryEntry)=>{if(entry.kind==='workspace'){setError('');setWorkspaceRequest({id:++workspaceSerial.current,path:entry.path});}else void openResults(entry.path);};
  const workspaceRecorded=(path:string,name:string,opened:boolean)=>{void resultsHistory.rememberWorkspace(path,name);if(opened){setExternalResult({path,name});setResultHistoryOpen(false);}};
  const runActions=<div className="sim-toolbar-actions"><button className="secondary sim-validate" disabled={!!active || code.processing || !summary || waiting || (code.mode==='ui' && !config.species.length)} onClick={validate} title={tr("检查 species、composition 和物料传递规则", "Check species, compositions, and material transfer rules")}><Check size={15}/><span>{tr("检查设置", "Check settings")}</span></button>{job?.status==='running'?<button className="sim-stop" onClick={cancel}><Square size={14}/>{tr("停止计算", "Stop calculation")}</button>:<button className="primary" disabled={!!active || code.processing || !summary || !runtime.available || waiting || (code.mode==='ui' && (!config.species.length || !config.points.length || missing.length>0))} title={tr("检查设置后选择保存位置；运行时自动保存，并进入结果页", "Check settings and choose a save location; results are saved automatically while running")} onClick={start}><Play size={15}/>{busy?tr("正在准备…", "Preparing…"):code.custom?tr("运行自定义代码", "Run custom code"):code.mode==='code' && code.dirty?tr("检查并运行代码", "Check and run code"):analysisPending?tr("正在更新…", "Updating…"):tr(`运行 ${Number.isFinite(total)?total.toLocaleString():'—'} 个平衡点`, `Run · ${Number.isFinite(total)?total.toLocaleString():'—'} ${total===1?'point':'points'}`)}</button>}<HelpTip label={tr("运行与保存", "Run and save")}>{tr("点击运行后选择保存位置，程序会新建本次结果文件夹，每个有效点完成后自动写入。运行开始后进入“结果”查看进度与数据。", "Choose a save location after clicking Run. A new result folder is created, and each valid point is saved as it completes. The Results page opens when the calculation starts.")}<br/>{tr("“保存设置”保存模拟参数和代码；“保存工作区”保存已载入的数据和图表视图。", "Save settings stores simulation parameters and code. Save workspace stores the loaded data and chart views.")}</HelpTip></div>;
  const fileTools=<><button className="sim-icon-btn" aria-label={tr("撤销模拟修改", "Undo simulation changes")} title={tr("撤销 · ⌘Z / Ctrl+Z", "Undo · ⌘Z / Ctrl+Z")} disabled={!!active||code.processing||!undo.canUndo} onClick={undo.undo}><Undo2 size={15}/></button><button className="sim-icon-btn" aria-label={tr("重做模拟修改", "Redo simulation changes")} title={tr("重做 · ⇧⌘Z / Ctrl+Shift+Z", "Redo · ⇧⌘Z / Ctrl+Shift+Z")} disabled={!!active||code.processing||!undo.canRedo} onClick={undo.redo}><Redo2 size={15}/></button><button className="sim-icon-btn" aria-label={tr("保存当前模拟", "Save current simulation")} title={tr("保存到历史 · ⌘S / Ctrl+S", "Save to history · ⌘S / Ctrl+S")} disabled={!!active||code.processing||waiting||saved} onClick={()=>operation(async()=>{await persist();setNotice(tr("模拟已保存。", "Simulation saved."));})}><Save size={16}/></button><details className="sim-file-menu" ref={fileMenu} onKeyDown={e=>{if(e.key==='Escape'){fileMenu.current?.removeAttribute('open');fileMenu.current?.querySelector('summary')?.focus();}}}><summary>{tr("文件", "File")}<ChevronDown size={12}/></summary><div className="sim-file-popover"><button className="sim-file-command" disabled={!!active||waiting||!summary||code.processing||code.mode==='code'} onClick={()=>{fileMenu.current?.removeAttribute('open');setProjectOpen(true);}}><FolderOpen size={16}/>{tr("项目与备注…","Project and notes…")}</button><button className="sim-file-command" aria-label={tr("载入设置", "Load settings")} title={tr("载入模拟设置", "Load simulation settings")} disabled={!!active || code.processing || waiting || !summary} onClick={load}><FolderOpen size={16}/>{tr("载入模拟设置…", "Load simulation settings…")}</button><button className="sim-file-command" aria-label={tr("保存设置", "Save settings")} title={tr("另存模拟设置", "Save simulation settings as")} disabled={!!active || code.processing || waiting || !summary} onClick={saveSettings}><FileOutput size={16}/>{tr("另存模拟设置…", "Save simulation settings as…")}</button><button className="sim-file-command" aria-label={tr("恢复到上次保存", "Restore last saved version")} title={tr("恢复到上次保存；仍可撤销", "Restore the last saved version; this can be undone")} disabled={saved||!!active||code.processing||waiting} onClick={()=>{fileMenu.current?.removeAttribute('open');revertSaved();}}><RotateCcw size={15}/>{tr("恢复到上次保存", "Restore last saved version")}</button></div></details></>;

  const simulationHistoryButton=<button className="secondary sim-history-trigger" aria-label={tr("模拟历史", "Simulation history")} title={tr("查看与切换模拟历史", "Browse and switch between simulations")} onClick={()=>{setHistoryOpen(true);void history.refresh().catch(e=>setError(simulationError(e)));}}><History size={16}/><span>{tr("历史", "History")}</span></button>;
  const tools=<div className="sim-toolbar">{isResults?<><button className="secondary sim-history-trigger" aria-label={tr("结果历史", "Result history")} title={tr("查看与打开结果历史", "Browse and open saved results")} onClick={()=>{setError('');setResultHistoryOpen(true);}}><History size={16}/><span>{tr("历史", "History")}</span></button>{(externalResult||job)&&<strong className="sim-result-name" title={externalResult?externalResult.path:job?.output_path}>{externalResult?.name||job?.name||job?.output_path.split(/[\\/]/).filter(Boolean).at(-1)}</strong>}<button className="secondary" disabled={!!active} title={tr("打开 EasyReaktoro 计算生成的结果文件夹", "Open a result folder created by EasyReaktoro")} onClick={()=>openResults()}><FolderOpen size={15}/>{tr("打开已保存结果", "Open saved results")}</button><HelpTip label={tr("打开已保存结果", "Open saved results")}>{tr("选择 EasyReaktoro 计算生成的整个结果文件夹，查看已完成的点、运行状态和守恒记录。已有 CSV 或 HTML 请使用“导入表格 / 工作区”。", "Choose the complete result folder created by EasyReaktoro to view completed points, calculation status, and balance records. For CSV or HTML files, use Import tables / workspace.")}</HelpTip><span className="sim-spacer"/>{job?.status==='running' && <button className="sim-stop" onClick={cancel}><Square size={14}/>{tr("停止计算", "Stop calculation")}</button>}</>:<>{simulationHistoryButton}<label className="sim-name" data-simulation-undo><input aria-label={tr("模拟名称", "Simulation name")} value={config.name} disabled={!!active || code.processing || waiting || code.mode==='code'} onChange={e=>patch({name:e.target.value})}/></label>{!!summary && history.ready && <span className="sim-save-state" title={tr(`模拟及代码保存在当前用户的本机历史中；计算结果另存。位置：${history.directory}\n${counts.aqueous || 0} 水相 · ${counts.mineral || 0} 矿物 · ${counts.gas || 0} 气相${summary?.dirty?' · 使用数据库尚未保存的修改':''}`, `Simulation settings and code are stored in the current user's local history; calculation results are saved separately. Location: ${history.directory}
${counts.aqueous || 0} aqueous · ${counts.mineral || 0} mineral · ${counts.gas || 0} gas${summary?.dirty?' · Uses unsaved database changes':''}`)}>{saved?(autoSave?tr("已自动保存", "Autosaved"):tr("已保存", "Saved")):(saveFailed?tr("保存失败", "Save failed"):autoSave?tr("正在保存…", "Saving…"):tr("未保存", "Unsaved"))}</span>}<div className="sim-file-tools"><button className="sim-icon-btn" aria-label={tr("新建模拟", "New simulation")} title={tr("新建模拟，保留当前历史", "Create a new simulation and keep the current history")} disabled={!!active||loading||!summary||code.processing} onClick={()=>createSimulation()}><Plus size={16}/><span>{tr("新建", "New")}</span></button>{fileTools}</div>{runActions}</>}</div>;
  const errorMessage=error&&<div className="sim-message error" role="alert"><span>{translateMessage(error)}</span>{backendDiagnostic?.location&&!code.custom&&<button type="button" className="text-btn" disabled={!!active||code.processing} onClick={()=>void locateBackendIssue()}>{tr("前往修改","Go to input")} <ArrowRight size={14}/></button>}{saveFailed&&<button className="text-btn" disabled={busy} onClick={()=>operation(async()=>{await persist();setNotice(tr("模拟历史已保存。", "Simulation history saved."));})}>{tr("重试保存", "Retry save")}</button>}<button aria-label={tr("关闭模拟错误", "Dismiss simulation error")} onClick={()=>setError('')}><X size={15}/></button></div>;
  return <div className={`simulation-page ${isResults?'view-results':'view-simulation'}`}>
    {visible && (toolbar?createPortal(tools,toolbar):tools)}
    {visible&&!isResults&&projectOpen&&createPortal(<ProjectEditor key={storageKey} config={config} entries={history.entries}
      onClose={()=>setProjectOpen(false)} onApply={project=>{
        setConfig(old=>{const next={...old};if(project)next.project=project;else delete next.project;return next;});
        setProjectOpen(false);
      }}/>,document.body)}
    {destination&&<ResultDestinationDialog key={destination.path} destination={destination} onChoice={value=>destinationAnswer.current?.(value)}/>}
    {missingSaveQuestion&&<ConfirmDialog title={tr("原模拟文件已删除", "The original simulation file was deleted")} confirmLabel={tr("放弃当前编辑并继续", "Discard current edits and continue")} cancelLabel={tr("继续编辑", "Keep editing")} saveLabel={tr("保留为新模拟", "Keep as a new simulation")} onCancel={()=>saveAnswer.current?.('cancel')} onConfirm={()=>saveAnswer.current?.('discard')} onSave={()=>saveAnswer.current?.('save')}><p>{tr("当前修改仍保留在窗口中。可以保存成一份新模拟，或放弃这些修改后切换；已删除的文件不会重新生成。", "Your current edits are still in this window. Save them as a new simulation or discard them before switching. The deleted file will not be recreated.")}</p></ConfirmDialog>}
    {saveQuestion&&<ConfirmDialog title={tr("保存当前模拟的修改？", "Save changes to this simulation?")} confirmLabel={tr("不保存并继续", "Continue without saving")} onCancel={()=>saveAnswer.current?.('cancel')} onConfirm={()=>saveAnswer.current?.('discard')} onSave={()=>saveAnswer.current?.('save')}><p>{tr("已关闭自动保存。保存会更新这份模拟的历史记录；不保存会恢复到上次保存的内容。", "Autosave is off. Saving updates this simulation in history; continuing without saving restores its last saved contents.")}</p></ConfirmDialog>}

    {visible&&isResults&&comparePaths&&createPortal(<RunComparison path={comparePaths[0]} initialPaths={comparePaths} onClose={()=>setComparePaths(undefined)}/>,document.body)}
    {visible&&isResults&&resultHistoryOpen&&<ResultHistory onCompare={paths=>{setResultHistoryOpen(false);setComparePaths(paths);}} entries={resultsHistory.entries} loading={resultsHistory.loading} error={error||resultsHistory.error} busy={busy||!!workspaceRequest} currentPath={externalResult?externalResult.path:job?.output_path} running={job?.status==='running'} onClose={()=>setResultHistoryOpen(false)} onOpen={openResultEntry} onForget={resultsHistory.forget}/>}
    {emptyTrashIds&&<ConfirmDialog title={tr("清空最近删除？", "Empty Recently Deleted?")} busy={busy} cancelLabel={tr("取消", "Cancel")} confirmLabel={tr(`删除 ${emptyTrashIds.length} 份模拟`, `Delete ${emptyTrashIds.length} simulations`)} onCancel={()=>setEmptyTrashIds(null)} onConfirm={emptyTrash}><p>{tr("将永久删除最近删除中的 ", "Permanently delete ")}{emptyTrashIds.length} {tr("份模拟设置与代码，无法恢复。计算结果和数据库文件都保留。", "simulation settings and code files from Recently Deleted. This cannot be undone. Result and database files will be kept.")}</p>{errorMessage}</ConfirmDialog>}
    {deleteEntry&&<ConfirmDialog title={tr("永久删除这份模拟？", "Permanently delete this simulation?")} busy={!!active} cancelLabel={tr("取消", "Cancel")} confirmLabel={tr("永久删除", "Delete permanently")} onConfirm={()=>removeHistory(deleteEntry,true)} onCancel={()=>setDeleteEntry(null)}><p>“{deleteEntry.name}{tr("”的模拟设置与代码文件将从本机删除，无法从最近删除恢复。已生成的计算结果文件仍保留。", "” settings and code files will be deleted from this computer and cannot be restored from Recently Deleted. Existing result files will be kept.")}</p>{errorMessage}</ConfirmDialog>}
    {historyOpen && <div className="sim-history-backdrop" onClick={()=>setHistoryOpen(false)}><aside ref={historyPanel} role="dialog" aria-modal="true" aria-label={tr("模拟历史", "Simulation history")} className="sim-history-panel" onClick={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setHistoryOpen(false);}if(e.key==='Tab'){const nodes=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)')];if(e.shiftKey&&document.activeElement===nodes[0]){e.preventDefault();nodes.at(-1)?.focus();}else if(!e.shiftKey&&document.activeElement===nodes.at(-1)){e.preventDefault();nodes[0]?.focus();}}}}><header><div><h2>{tr("模拟历史", "Simulation history")}</h2><p>{tr("每份模拟保留自己的 species、参数与代码。", "Each simulation keeps its own species, parameters, and code.")}</p></div><button autoFocus className="sim-icon-btn" aria-label={tr("关闭模拟历史", "Close simulation history")} onClick={()=>setHistoryOpen(false)}><X size={19}/></button></header><div className="sim-history-tools"><input aria-label={tr("搜索模拟历史", "Search simulation history")} placeholder={tr("名称、项目、数据库或编号…", "Name, project, database or ID…")} value={historySearch} onChange={e=>setHistorySearch(e.target.value)}/><button className="secondary" disabled={!summary||!!active||code.processing} onClick={()=>createSimulation()}><Plus size={14}/>{tr("新建", "New")}</button><button className="secondary" disabled={!history.ready||!!active||code.processing} onClick={()=>createSimulation(true)}><Copy size={14}/>{tr("复制当前", "Duplicate current")}</button></div><div className="sim-history-tabs"><button className={!trashView?'active':''} onClick={()=>setTrashView(false)}>{tr("所有模拟 · ", "All simulations · ")}{history.entries.length}</button><button className={trashView?'active':''} onClick={()=>{setTrashView(true);void historyList(true).then(v=>setTrashEntries(v.entries)).catch(e=>setError(simulationError(e)));}}>{tr("最近删除", "Recently Deleted")}</button>{trashView&&<button className="history-clear-trash" disabled={!trashEntries.length||!!active} onClick={()=>{setError('');setEmptyTrashIds(trashEntries.map(entry=>entry.id));}}><Trash2 size={13}/>{tr("清空最近删除…", "Empty Recently Deleted…")}</button>}</div>{!deleteEntry&&!emptyTrashIds&&errorMessage}{notice&&<div className="sim-message" role="status">{translateMessage(notice)}</div>}<HistoryGroups key={trashView?'trash':'simulations'} entries={trashView?trashEntries:history.entries} search={historySearch}
      fields={e=>[e.name,e.database.name,e.id+'.json',e.database.path,e.last_result]}
      empty={historySearch.trim()?tr("没有匹配的模拟。", "No matching simulations."):trashView?tr("没有已删除的模拟。", "No deleted simulations."):tr("还没有模拟历史。选择数据库后即可开始。", "No simulation history yet. Choose a database to get started.")}>
      {e=><article key={e.id} className={e.id===history.document?.id?'active':''}><button disabled={!!active||code.processing} onClick={()=>trashView?restoreHistory(e):selectHistory(e)}><strong>{e.name}{e.id===history.document?.id&&<small>{tr("当前", "Current")}</small>}</strong><span>{e.database.name} · {e.species_count} {tr("个 species · ", "species · ")}{e.point_count} {e.calculation_type==='predominance'?tr('个网格点','grid nodes'):tr("个路径位置", "path positions")}</span><time>{historyDate(e.updated_at)}</time><span className="history-file-id" title={`${e.id}.json`}>{tr("文件：", "File: ")}{e.id}.json</span></button><div className="history-entry-actions"><button className="text-btn" onClick={()=>void invoke('reveal_path',{path:`${history.directory}/${trashView?'Trash/':''}${e.id}.json`}).catch(error=>setError(simulationError(error)))}>{tr("显示文件", "Show file")}</button>{trashView?<button className="text-btn" disabled={!!active} onClick={()=>restoreHistory(e)}><RotateCcw size={13}/>{tr("恢复模拟", "Restore simulation")}</button>:<button className="text-btn" disabled={!!active||code.processing} onClick={()=>removeHistory(e)}><Trash2 size={13}/>{tr("移到最近删除", "Move to Recently Deleted")}</button>}<button className="text-btn" disabled={!!active||code.processing} onClick={()=>setDeleteEntry(e)}><Trash2 size={13}/>{tr("永久删除…", "Delete permanently…")}</button>{e.last_result&&<button className="text-btn" disabled={!!active} onClick={()=>void openResults(e.last_result)}>{tr("查看结果", "View results")}<ArrowRight size={13}/></button>}</div></article>}
    </HistoryGroups><footer><span>{tr("保存在当前电脑的用户目录。分享模拟请另存设置；计算结果单独保留。", "Stored in this computer's user folder. To share a simulation, save a settings file; calculation results are stored separately.")}</span><button className="text-btn" title={history.directory} onClick={()=>{void invoke('reveal_path',{path:history.directory}).catch(e=>setError(simulationError(e)));}}>{tr("在文件夹中显示模拟历史", "Show simulation history in folder")}</button></footer></aside></div>}
    {!isResults && <>
      <div className="sim-mode-bar" data-editor={code.mode}>
        <div className="sim-calculation-kind" role="group" aria-label={tr('计算类型','Calculation type')}
          title={tr('两种计算的设置分别保留','Settings are retained for both calculation types')}>
          {(['reaction','predominance'] as const).map(kind=><button key={kind} aria-pressed={(config.calculation_type||'reaction')===kind}
            disabled={!!active||code.processing||waiting||code.mode==='code'}
            onClick={()=>{
              if((config.calculation_type||'reaction')===kind)return;
              patch({calculation_type:kind,...(kind==='predominance'&&!config.diagram?{diagram:defaultDiagram(config,items)}:{})});
              goToStep('conditions');
            }}>
            {kind==='reaction'?tr('反应模拟','Reaction simulation'):tr('优势图','Predominance diagram')}
          </button>)}
        </div>
        <span className="sim-spacer"/>
        <div className="sim-editor-switch" role="group" aria-label={tr('模拟编辑方式','Simulation editor mode')}>
          <button aria-pressed={code.mode==='ui'} disabled={code.processing || waiting || !summary} onClick={()=>code.mode!=='ui' && code.showUI()}><PanelsTopLeft size={14}/>{tr('图形','Visual')}</button>
          <button aria-pressed={code.mode==='code'} disabled={code.processing || waiting || !summary} onClick={()=>code.mode!=='code' && code.showCode()}><Code2 size={14}/>{tr('代码','Code')}</button>
        </div>
        <button className="sim-view-results" onClick={()=>changeView('results')} title={tr('进入独立结果页，计算开始后会自动切换','Open the Results page. It opens automatically when a calculation starts.')}>{tr('查看结果','View results')}<ArrowRight size={14}/></button>
      </div>
      {code.mode==='ui' && <div className="sim-stepbar">
        <div className="sim-tabs" role="tablist" aria-label={tr('模拟步骤','Simulation steps')}>
          {[['species','01',tr('系统 species','System species')],['materials','02',tr('初始物质','Initial materials')],['conditions','03',isDiagram?tr('优势图设置','Diagram setup'):tr('计算流程','Calculation process')]].map(([key,n,title])=>{
            const issue=steps.find(s=>s.id===key)?.issue;
            return <button key={key} role="tab" aria-selected={tab===key} aria-controls={'sim-tab-'+key} id={'sim-nav-'+key}
              disabled={disableNavigation} onClick={()=>goToStep(key)}>
              <span>{n}</span>{title}{!loading&&!analysisPending&&issue&&<i className="sim-step-pending" title={issue}/>}
            </button>;
          })}
          <button role="tab" className="sim-model-link" aria-selected={tab==='activity'} aria-controls="sim-tab-activity" id="sim-nav-activity"
            disabled={disableNavigation} onClick={()=>goToStep('activity')}
            title={modelStep?.issue||tr('更改模型或求解设置','Change models or solver settings')}>
            <SlidersHorizontal size={14}/>
            <span className="sim-model-name">{modelStep?.title||tr('活度模型','Activity models')}</span>
            {modelStep?.modelLabel&&<strong>{modelStep.modelLabel}</strong>}
            {!loading&&!analysisPending&&modelStep?.issue&&<i className="sim-step-pending"/>}
          </button>
        </div>
      </div>}
    </>}
    {(error || notice || (!isResults && (loading || !runtime.available || (missing.length>0 && !!summary)))) && <div className="sim-messages">{!historyOpen&&!resultHistoryOpen&&!deleteEntry&&!emptyTrashIds&&errorMessage}{!historyOpen&&notice && <div className="sim-message" role="status"><span>{translateMessage(notice)}</span><button aria-label={tr("关闭模拟提示", "Dismiss simulation message")} onClick={()=>setNotice('')}><X size={15}/></button></div>}{!isResults && <>{loading && <div className="sim-message">{tr("正在读取数据库 species…", "Loading database species…")}</div>}{!runtime.available && <div className="sim-message"><span>{tr("连接 Reaktoro 后即可检查设置并计算；当前设置可以继续编辑。", "Connect to Reaktoro to check settings and run calculations. You can continue editing the current settings.")}</span>{onRuntime && <button className="text-btn" onClick={onRuntime}>{tr("连接环境", "Connect environment")}</button>}</div>}{missing.length>0 && summary && !loading && tab!=='species' && <div className="sim-message error" role="alert"><span>{tr("当前数据库未提供 ", "The current database does not provide ")}{missing.length} {tr("个已选 species。", "selected species.")}</span><button className="text-btn" onClick={()=>goToStep('species')}>{tr("查看并移除", "Review and remove")}</button></div>}</>}</div>}
    {isResults&&!resultHistoryOpen&&resultsHistory.error&&<div className="sim-message error" role="alert">{resultsHistory.error}</div>}
    {!isResults && code.custom && <div className="sim-custom-banner"><Code2 size={14}/><span>{tr("已修改求解代码。图形设置只展示参数，计算将使用你修改后的代码。", "The solver code has been modified. Visual settings show the parameters; calculations will use your modified code.")}</span><button className="text-btn" disabled={!!active || code.processing} onClick={code.resetProgram}>{tr("恢复标准求解", "Restore standard solver")}</button></div>}
    <div className="sim-workspace">{!summary && !isResults?<div className="sim-empty"><Atom size={32}/><h2>{tr("选择计算数据库", "Choose a calculation database")}</h2><p>{tr("打开数据库后选择系统 species。“结果”可独立打开已有计算或表格。", "Open a database, then choose the system species. You can open existing calculations or tables independently in Results.")}</p><button className="primary" onClick={onDatabases}>{tr("选择数据库", "Choose database")}<ArrowRight size={15}/></button></div>:<>
      <div className="sim-tab-panel" data-simulation-undo role="tabpanel" id="sim-tab-species" aria-labelledby="sim-nav-species" hidden={isResults || code.mode==='code' || tab!=='species'}><SimulationSpecies groups={groups} key={`${storageKey}:${draftEpoch}`} {...{items,config,patch}} handleId={handleId} preferences={SIMULATION_DEFAULTS} disabled={!!active || code.processing || waiting} onError={setError}/></div>
      <div className="sim-tab-panel" data-simulation-undo role="tabpanel" id="sim-tab-materials" aria-labelledby="sim-nav-materials" hidden={isResults || code.mode==='code' || tab!=='materials'}><SimulationMaterials onEditParameter={editParameter} key={`${storageKey}:${draftEpoch}`} {...{items,patch}} config={tab==='materials'?config:analysisConfig} disabled={!!active || code.processing || waiting} onError={setError}/></div>
      <div className="sim-tab-panel scroll" data-simulation-undo role="tabpanel" id="sim-tab-conditions" aria-labelledby="sim-nav-conditions" hidden={isResults || code.mode==='code' || tab!=='conditions'}>{isDiagram?<PredominanceSettings {...{items,config,patch}} onNavigate={setTab} disabled={!!active || code.processing || waiting}/>:<SimulationConditions diagnostic={backendDiagnostic&&{...backendDiagnostic,message:translateMessage(error)}} locateDiagnostic={locateDiagnostic} editParameter={parameterEdit} key={`${storageKey}:${draftEpoch}`} onMaterials={()=>setTab('materials')} {...{items,config,patch}} disabled={!!active || code.processing || waiting} onError={setError}/>}</div>
      <div className="sim-tab-panel scroll" data-simulation-undo role="tabpanel" id="sim-tab-activity" aria-labelledby="sim-nav-activity" hidden={isResults || code.mode==='code' || tab!=='activity'}><SimulationActivity {...{items,config,patch}} disabled={!!active || code.processing || waiting} phreeqcAvailable={supportsPhreeqc(summary)}/></div>
      {code.document && <div className="sim-tab-panel sim-code-panel" hidden={isResults || code.mode!=='code'}><Suspense fallback={<div className="sim-list-empty">{tr("正在打开代码编辑器…", "Opening code editor…")}</div>}><SimulationCode key={storageKey} calculationType={isDiagram?'predominance':'reaction'} document={code.document} onChange={code.edit} disabled={!!active} visible={visible && !isResults && code.mode==='code'} dirty={code.dirty} processing={code.processing} issues={code.issues} persisted={code.persisted} onApply={()=>operation(async()=>{await code.resolveConfig();setNotice(tr("代码和参数检查通过；计算时还会检查求解收敛与物料守恒。", "Code and parameter checks passed. Calculations will also check convergence and material balance."));})} onDiscard={code.discard} onRestore={code.restore} canRestore={code.canRestore} custom={code.custom} onResetProgram={code.resetProgram}/></Suspense></div>}
      {code.mode==='ui' && code.canRestore && <div className="sim-code-recovery"><span>{tr("已保留上次代码，可继续编辑。", "Your previous code has been kept and can be edited further.")}</span><button className="text-btn" disabled={!!active || code.processing} onClick={code.restore}>{tr("恢复上次代码", "Restore previous code")}</button></div>}
    </>}
      <div className="sim-tab-panel sim-result-panel" hidden={!isResults}><SimulationResults recent={resultsHistory.entries} onEditError={job?.error_location&&startedConfig.current?.jobId===job.job_id&&startedConfig.current.storageKey===storageKey&&startedConfig.current.config===configSignature&&!code.dirty&&!code.custom?()=>{const issue=simulationDiagnostic({diagnostic:job.diagnostic,location:job.error_location});if(issue.location){setError(issue.message);setBackendDiagnostic(issue);void locateBackendIssue();}}:undefined} openRequest={resultOpenRequest} workspaceRequest={workspaceRequest} onWorkspaceRecorded={workspaceRecorded} onWorkspaceRequestDone={()=>setWorkspaceRequest(null)} onExternalSource={setExternalResult} job={job} visible={isResults && visible} onError={setError} onNotice={setNotice} theme={theme} preferences={RESULT_DEFAULTS} onOpenRun={()=>openResults()} onSimulation={()=>changeView('simulation')} onResultsHome={()=>{if(job?.status!=='running')setJob(null);}}/></div>
    </div>
    {!isResults && summary && !loading && code.mode==='ui' && !code.custom && <section className="sim-setup-review" aria-label={tr("模拟设置摘要", "Simulation settings summary")}>
      {reviewOpen && <div className="sim-review-grid" id="sim-summary" aria-busy={analysisPending}>
        {steps.map(step=><button key={step.id} disabled={analysisPending} onClick={()=>goToStep(step.id)}>
          <strong>{step.title}</strong><span>{step.modelLabel || step.detail}</span>
          {step.issue&&<small className="pending">{step.issue}</small>}
        </button>)}
      </div>}
      <div className="sim-review-bar">
        <button className="text-btn" aria-expanded={reviewOpen} aria-controls={reviewOpen?'sim-summary':undefined} onClick={()=>setReviewOpen(!reviewOpen)}>
          <ChevronUp size={14} style={{transform:reviewOpen?'rotate(180deg)':undefined}}/>{tr('设置摘要','Settings summary')}
        </button>
        {analysisPending?<span className="sim-setup-note" role="status">{tr('正在更新设置摘要…','Updating settings summary…')}</span>
          :firstIssue?<button className="sim-next-issue" onClick={()=>goToStep(firstIssue.id)}><Info size={14}/>{firstIssue.issue}<ArrowRight size={14}/></button>
          :!nextStep&&!active&&runtime.available&&!error&&<span className="sim-setup-note">{tr('可直接运行，开始前会自动检查设置。','Click Run to check the settings and start the calculation.')}</span>}
        {nextStep&&nextStep.id!==firstIssue?.id&&<button className="secondary" onClick={()=>goToStep(nextStep.id)}>
          {tr('下一步：','Next: ')}{nextStep.title}<ArrowRight size={14}/>
        </button>}
      </div>
    </section>}
  </div>;
}
