// @vitest-environment jsdom
import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {setLanguage,registerMessages} from './i18n';
import App,{normalizePreferences,SpeciesEditor,NewDatabase,ImportDialog,ExportDialog,ModelParameterTable} from './AppV3';
import {PeriodicTable,ElementChooser} from './chemistry';
import {DEFAULT_TRIAL_TP,TrialConditions,readTrialTP,ReadableNumber,type TrialTP} from './database-reading';
import {DatabaseSwitcher} from './DatabaseSwitcher';

const mocks=vi.hoisted(()=>({invoke:vi.fn(),open:vi.fn(),save:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke:mocks.invoke}));
vi.mock('@tauri-apps/api/event',()=>({listen:async()=>()=>{}}));
vi.mock('@tauri-apps/plugin-dialog',()=>({open:mocks.open,save:mocks.save}));
vi.mock('@tauri-apps/api/window',()=>({getCurrentWindow:()=>({onCloseRequested:async()=>()=>{},destroy:vi.fn()})}));
const runtime={available:true,status:'ready',version:'2.13.0',python:'/test/env/bin/python'};
const summary={handle_id:'local',kind:'rtdb',path:'/test/热液实验.rtdb',embedded_name:'热液实验',read_only:false,dirty:false,species_count:2,element_count:2,native_exportable_count:0};
const species={id:'water',name:'水的原始名称',formula:'H2O(aq)',state:'Aqueous',model:'extended-maier-kelley',charge:0,elements:['H','O']};
const definition={id:'extended-maier-kelley',label:'Extended Maier–Kelley',description:'测试模型说明',creatable:true,states:['Aqueous'],parameters:[{name:'G298',label:'测试自由能',unit:'J/mol',help:'测试参数说明',required:true}]};
let handler:(command:string,args:any)=>any;
beforeEach(()=>{
 setLanguage('zh-CN');vi.clearAllMocks();
 // Node can expose a process-level stub without the Web Storage API.
 const data=new Map<string,string>();
 vi.stubGlobal('localStorage',{getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v)});
 registerMessages({'测试模型说明':'Standard-state properties from the selected model.','测试自由能':'Reference Gibbs energy','测试参数说明':'Use the stated reference conditions.','测试后台错误':'The database could not be read.'});
 handler=(command,args)=>{
  switch(command){
   case 'settings_load':return normalizePreferences({language:'zh-CN',recent_databases:[{path:summary.path,name:'热液实验',opened_at:''}]});
   case 'settings_save':return {success:true};
   case 'paths_exist':return args.paths.map((path:string)=>({path,exists:true}));
   case 'runtime_probe':return runtime;
   case 'catalog_list':return {entries:[]};
   case 'rtdb_open':return {summary};
   case 'rtdb_list_info':return {items:args.paths.map((path:string)=>({path,status:'ready',species_count:2,element_count:2}))};
   case 'species_page':return {items:[species],total:1,states:['Aqueous'],models:['extended-maier-kelley']};
   case 'species_details':return {...species,molar_mass_kg_mol:0.018015279999999998,composition:{H:2,O:1},model:{type:'extended-maier-kelley',parameters:{G298:-1000}},notes:'测试模型说明',references:['测试模型说明']};
   case 'model_definitions':return {items:[definition]};
   case 'database_summary':return {summary};
   default:return {items:[]};
  }
 };
 mocks.invoke.mockImplementation((command,args)=>Promise.resolve().then(()=>handler(command,args)));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.useRealTimers();setLanguage('zh-CN');});

it('normalizes and restores the chosen language',()=>{
 expect(normalizePreferences({language:'en'}).language).toBe('en');
 expect(normalizePreferences({language:'en-AU'}).language).toBe('en');
 expect(normalizePreferences({language:'zh-CN'}).language).toBe('zh-CN');
 expect(normalizePreferences({language:42}).language).toBe('zh-CN');
});
it('starts in saved English while preserving the database filename',async()=>{
 const original=handler;handler=(command,args)=>command==='settings_load'?{...original(command,args),language:'en'}:original(command,args);
 render(<App/>);
 await screen.findByRole('button',{name:'New simulation'});
 expect(screen.getByText('Manage databases and species')).toBeTruthy();
 expect(screen.getByRole('button',{name:/热液实验 \/test\/热液实验.rtdb/})).toBeTruthy();
 expect(document.documentElement.lang).toBe('en');
});
it('keeps the English layout language while changing theme and density',async()=>{
 const original=handler;handler=(command,args)=>command==='settings_load'?{...original(command,args),language:'en'}:original(command,args);
 render(<App/>);await screen.findByRole('button',{name:'New simulation'});
 fireEvent.click(screen.getByRole('button',{name:'Settings'}));
 fireEvent.change(screen.getByRole('combobox',{name:'Appearance'}),{target:{value:'dark'}});
 expect(document.documentElement.lang).toBe('en');
 fireEvent.change(screen.getByRole('combobox',{name:'Interface density'}),{target:{value:'compact'}});
 expect(document.documentElement.lang).toBe('en');
});
it('persists a settings language change without replacing the open database or selected species',async()=>{
 render(<App/>);
 fireEvent.click(await screen.findByRole('button',{name:/热液实验 \/test\/热液实验.rtdb/}));
 await screen.findByText('摩尔质量 (kg/mol)');
 const reads=mocks.invoke.mock.calls.filter(([command])=>command==='species_details').length;
 fireEvent.click(screen.getByRole('button',{name:'设置'}));
 fireEvent.change(screen.getByRole('combobox',{name:'界面语言'}),{target:{value:'en'}});
 await screen.findByRole('combobox',{name:'Interface language'});
 await waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('settings_save',{settings:expect.objectContaining({language:'en'})}));
 fireEvent.click(screen.getByRole('button',{name:'Database'}));
 expect(await screen.findByText('Molar mass (kg/mol)')).toBeTruthy();
 expect(screen.getByRole('heading',{name:'水的原始名称'})).toBeTruthy();
 expect(mocks.invoke.mock.calls.filter(([command])=>command==='species_details')).toHaveLength(reads);
 expect(mocks.invoke.mock.calls.some(([command])=>command==='database_close')).toBe(false);
 fireEvent.click(screen.getByRole('button',{name:'Sources and references'}));
 expect(screen.getAllByText('测试模型说明').length).toBeGreaterThan(0);
});
it('translates an open species form without remounting or overwriting its entries',async()=>{
 const onClose=vi.fn();render(<SpeciesEditor handleId='local' existing={null} onClose={onClose} onSaved={vi.fn()}/>);
 await screen.findByRole('option',{name:'Extended Maier–Kelley'});
 const name=screen.getByLabelText('species 名称');fireEvent.change(name,{target:{value:'测试模型说明'}});
 const parameter=screen.getByLabelText(/测试自由能/);fireEvent.change(parameter,{target:{value:'-12345.678901234'}});
 act(()=>setLanguage('en'));
 expect(screen.getByLabelText('Species name')).toBe(name);expect((name as HTMLInputElement).value).toBe('测试模型说明');
 expect(screen.getByLabelText(/Reference Gibbs energy/)).toBe(parameter);expect((parameter as HTMLInputElement).value).toBe('-12345.678901234');
 expect(screen.getByText('Standard-state properties from the selected model.')).toBeTruthy();
 expect(screen.getByText('Use the stated reference conditions.')).toBeTruthy();
 expect(mocks.invoke.mock.calls.filter(([command])=>command==='model_definitions')).toHaveLength(1);
 expect(screen.getByRole('dialog').textContent).not.toMatch(/[\u3400-\u9fff]/);
 fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
 expect(screen.getByRole('alertdialog').textContent).toContain('Discard changes to this species?');expect(onClose).not.toHaveBeenCalled();
});
it('keeps periodic-table selections and search while switching element names',()=>{
 function Harness(){const [selected,onChange]=useState(['H']);return <PeriodicTable selected={selected} onChange={onChange}/>;}
 render(<Harness/>);const search=screen.getByRole('textbox',{name:'查找元素'});fireEvent.change(search,{target:{value:'氧'}});
 act(()=>setLanguage('en'));
 expect(screen.getByRole('textbox',{name:'Find elements'})).toBe(search);expect((search as HTMLInputElement).value).toBe('氧');
 expect(screen.getByRole('button',{name:'H Hydrogen'}).getAttribute('aria-pressed')).toBe('true');
 fireEvent.keyDown(search,{key:'Enter'});expect(screen.getByRole('button',{name:'O Oxygen'}).getAttribute('aria-pressed')).toBe('true');
 expect(screen.getByRole('button',{name:'Og Oganesson'}).getAttribute('title')).toBe('Oganesson · Og');
});
it('retains unapplied element choices in the open dialog through a language change',()=>{
 const onApply=vi.fn();render(<ElementChooser selected={['H']} onApply={onApply} onClose={vi.fn()}/>);
 fireEvent.click(screen.getByRole('button',{name:'O 氧'}));act(()=>setLanguage('en'));
 expect(screen.getByRole('dialog',{name:'Choose constituent elements'})).toBeTruthy();
 expect(onApply).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Use these elements'}));expect(onApply).toHaveBeenCalledWith(['H','O']);
});
it('preserves trial units, physical values, and complete precision across language changes',()=>{
 let latest:TrialTP=DEFAULT_TRIAL_TP;
 function Harness(){const [value,onChange]=useState({...DEFAULT_TRIAL_TP});latest=value;return <><TrialConditions value={value} onChange={onChange}/><ReadableNumber value={0.018015279999999998}/></>;}
 render(<Harness/>);const temp=screen.getByLabelText('试算温度 (°C)');fireEvent.change(temp,{target:{value:'125.25'}});fireEvent.change(screen.getByLabelText('试算压力单位'),{target:{value:'MPa'}});
 const before=readTrialTP(latest);act(()=>setLanguage('en'));
 expect(screen.getByLabelText('Trial temperature (°C)')).toBe(temp);expect(readTrialTP(latest)).toEqual(before);
 expect((screen.getByLabelText('Trial pressure unit') as HTMLSelectElement).value).toBe('MPa');
 expect(screen.getByLabelText('View full value 0.01801528')).toBeTruthy();expect(screen.getByText('0.018015279999999998')).toBeTruthy();
});
it('translates database switching controls and counts without translating user names or paths',async()=>{
 setLanguage('en');const choose=vi.fn();
 render(<DatabaseSwitcher name='热液实验' current={{kind:'rtdb',name:'热液实验',path:summary.path}} currentCounts={{species_count:2,element_count:2}} dirty={false} disabled={false} catalog={[]} recents={[{name:'热液实验',path:summary.path}]} onChoose={choose} onFile={vi.fn()} onCombine={vi.fn()} onInspect={vi.fn()}/>);
 fireEvent.click(screen.getByRole('button',{name:'Switch simulation database'}));
 expect(screen.getByRole('dialog',{name:'Choose simulation database'})).toBeTruthy();expect(screen.getByText('2 species · 2 elements')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'热液实验 2 species · 2 elements'}));expect(choose).toHaveBeenCalledWith({kind:'rtdb',name:'热液实验',path:summary.path});
});
it('localizes native database save dialogs without changing chosen filenames',async()=>{
 setLanguage('en');mocks.save.mockResolvedValue('/test/原样保留.rtdb');render(<NewDatabase onClose={vi.fn()} onCreated={vi.fn()}/>);
 fireEvent.click(screen.getByRole('button',{name:'Choose…'}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({title:'Save EasyReaktoro database',filters:[{name:'EasyReaktoro database',extensions:['rtdb']}]})));
 expect(await screen.findByDisplayValue('/test/原样保留.rtdb')).toBeTruthy();
});
it('provides English import and export guidance while retaining scientific identifiers and units',()=>{
 setLanguage('en');const {unmount}=render(<ImportDialog summary={summary as any} onClose={vi.fn()} onDone={vi.fn()}/>);
 expect(screen.getByRole('dialog').textContent).toContain('Source files are not modified');expect(screen.getByRole('dialog').textContent).not.toMatch(/[\u3400-\u9fff]/);unmount();
 render(<ExportDialog summary={summary as any} onClose={vi.fn()} onDone={vi.fn()}/>);
 expect(screen.getByRole('dialog').textContent).toContain('Share a database copy (RTDB)');
 expect(screen.getByRole('dialog').textContent).not.toMatch(/[\u3400-\u9fff]/);
 expect(screen.getByRole('dialog').textContent).toContain('Temperature–pressure interpolation data (YAML)');
 fireEvent.change(screen.getByLabelText('Export format'),{target:{value:'interpolation'}});
 expect(screen.getByLabelText('Minimum temperature (°C)')).toBeTruthy();expect(screen.getByLabelText('Maximum pressure (bar)')).toBeTruthy();
 expect(screen.getByRole('dialog').textContent).not.toMatch(/[\u3400-\u9fff]/);
});
it('translates registry labels without rounding or converting the model parameter itself',()=>{
 setLanguage('en');render(<ModelParameterTable value={{G298:-12345.678901234}} definition={definition as any}/>);
 expect(screen.getByText('Reference Gibbs energy')).toBeTruthy();expect(screen.getByText('J/mol')).toBeTruthy();expect(screen.getByText('-12345.678901234')).toBeTruthy();
});

it('keeps English save failures visible until dismissed, independently of message wording',async()=>{
 const original=handler;handler=(command,args)=>command==='settings_load'?{...original(command,args),language:'en'}:command==='settings_save'?Promise.reject(new Error('No space left on device')):original(command,args);
 render(<App/>);await screen.findByRole('button',{name:'New simulation'});
 fireEvent.click(screen.getByRole('button',{name:'Settings'}));
 vi.useFakeTimers();
 await act(async()=>{fireEvent.change(screen.getByRole('combobox',{name:'Appearance'}),{target:{value:'dark'}});await Promise.resolve();await Promise.resolve();});
 const alert=screen.getByRole('alert');expect(alert.textContent).toContain('Could not save settings:');expect(alert.textContent).toContain('insufficient free space');
 act(()=>vi.advanceTimersByTime(7000));expect(screen.getByRole('alert')).toBe(alert);
 act(()=>setLanguage('zh-CN'));expect(screen.getByRole('alert')).toBe(alert);expect(alert.textContent).toContain('设置保存失败');
 fireEvent.click(screen.getByRole('button',{name:'关闭提示'}));expect(screen.queryByRole('alert')).toBeNull();
});
it('still dismisses ordinary successful saves automatically',async()=>{
 const original=handler;handler=(command,args)=>command==='rtdb_open'?{summary:{...summary,dirty:true}}:command==='rtdb_save'?{success:true,summary:{...summary,dirty:false}}:original(command,args);
 render(<App/>);fireEvent.click(await screen.findByRole('button',{name:/热液实验 \/test\/热液实验.rtdb/}));await screen.findByRole('heading',{name:'热液实验'});
 vi.useFakeTimers();
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'保存'}));await Promise.resolve();await Promise.resolve();});
 expect(screen.queryByRole('alert')).toBeNull();expect(screen.getByText('数据库已保存')).toBeTruthy();
 act(()=>vi.advanceTimersByTime(7000));expect(screen.queryByText('数据库已保存')).toBeNull();
});

it('edits a converted MRB fit in English with explicit units and preserves the original reaction',async()=>{
  setLanguage('en');
  const existing={id:'m',name:'HF(aq)',formula:'HF',composition:{H:1,F:1},charge:0,state:'Aqueous',
    model:{type:'converted-standard-state',kind:'mrb',native_type:'Modified Ryzhenko–Bryzgalin',parameters:{pK0:3,Azz:1,Bzz:2,Code:'internal'}},
    reaction:{reactants:{'H+1(aq)':1,'F-1(aq)':1}},dependencies:['F-1(aq)','H+1(aq)'],
    editable_parameters:['pK0','Azz','Bzz'].map((name,i)=>({name,value:[3,1,2][i]})),provenance:{source:'Study',water_count:1}};
  const onSaved=vi.fn();
  handler=(cmd)=>cmd==='model_definitions'?{items:[{id:'converted-standard-state',label:'转换标准态模型',creatable:false,states:[],parameters:[]}]}:
    cmd==='model_fit_mrb'?{parameters:{pK0:3.1,Azz:.8,Bzz:0},rmse:.01,r_squared:.97}:{items:[]};
  render(<SpeciesEditor handleId='local' existing={existing} onClose={()=>{}} onSaved={onSaved}/>);
  const form=await screen.findByRole('dialog');
  expect(form.textContent).not.toMatch(/[\u3400-\u9fff]/);
  expect(form.textContent).not.toContain('internal');
  fireEvent.change(screen.getByLabelText('Data source (optional)'),{target:{value:''}});
  fireEvent.click(screen.getByRole('button',{name:/Fit equilibrium constants/}));
  fireEvent.change(screen.getByLabelText('Input quantity'),{target:{value:'lnK'}});
  for(const row of form.querySelectorAll('.mrb-data-row'))fireEvent.change(row.querySelectorAll('input')[2],{target:{value:'-5'}});
  fireEvent.click(screen.getByRole('button',{name:'Fit MRB parameters'}));
  await screen.findByText('Fitted parameters applied to this form');
  fireEvent.click(screen.getByRole('button',{name:'Save species'}));
  await waitFor(()=>expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0]).toMatchObject({model:existing.model, reaction:existing.reaction,
    provenance:{source:'',water_count:1}, parameter_edits:{pK0:3.1,Azz:.8,Bzz:0},
    mrb_calibration:{value_kind:'lnK',units:{temperature:'°C',pressure:'bar'}}});
});
