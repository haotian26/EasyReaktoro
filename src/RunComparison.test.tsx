// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {setLanguage} from './i18n';
import {RunComparison} from './RunComparison';
import {ChartRunPicker,chartContext} from './ChartRunPicker';

const {invoke,open}=vi.hoisted(()=>({invoke:vi.fn(),open:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke}));
vi.mock('@tauri-apps/plugin-dialog',()=>({open,save:vi.fn()}));
afterEach(()=>{cleanup();invoke.mockReset();open.mockReset();setLanguage('zh-CN');});
const key='/materials/0/inputs/1/amount';
const response={
  unit:'1',cycles:[1,2],diagram:false,changes:[{key,values:[1,2],numeric:true,context:['amount','NaCl','mol']}],
  runs:[0,1].map(i=>({id:'abc'+i,name:'brine',species:['H2O','Na+'],solutes:['Na+'],elements:['Na'],warnings:i?['other_inputs']:[],
    changed_species:[],successful:2,total:2,input:1+i,input_delta:i,points:[{x:1,value:i+6,delta:i,sensitivity:i||null,temperature_c:25,pressure_bar:1}]}))
};
it('inherits the chart quantity, filters species and retains the baseline',async()=>{
  setLanguage('en');
  invoke.mockResolvedValue(response);open.mockResolvedValue(['/example/B']);
  render(<RunComparison selection={{metric:'pH'}} path="/example/A" onClose={()=>{}}/>);
  fireEvent.click(screen.getByText('Add results'));
  await screen.findByText('Point comparison');
  expect(invoke).toHaveBeenCalledWith('simulation_call',{payload:{action:'compare_runs',paths:['/example/A','/example/B'],cycle:1,metric:'pH'}});
  fireEvent.change(screen.getByLabelText('Quantity'),{target:{value:'molality'}});
  await waitFor(()=>expect(invoke.mock.calls.at(-1)?.[1].payload.species).toBe('Na+'));
  expect(screen.queryByRole('option',{name:'H2O'})).toBeNull();
  expect(screen.queryByText(/Sensitivity/)).toBeNull();
  fireEvent.change(screen.getByLabelText('View'),{target:{value:'delta'}});
  expect(screen.getByText('Point comparison')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Remove B'));
  expect(screen.queryByText('Point comparison')).toBeNull();
  expect(screen.getByText('A · Baseline')).toBeTruthy();
});
it('keeps the current comparison after an invalid selection and localizes errors',async()=>{
  invoke.mockResolvedValueOnce(response).mockRejectedValueOnce({diagnostic:'坐标类型不同，请选择路径或坐标轴一致的结果。'});
  open.mockResolvedValueOnce(['/a']).mockResolvedValueOnce(['/b']).mockResolvedValueOnce(['/c']);
  render(<RunComparison selection={{metric:'pH'}} path="/a" onClose={()=>{}}/>);
  fireEvent.click(screen.getByText('添加结果'));
  await screen.findByRole('alert');
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('添加结果'));
  await screen.findByText('逐点对照');
  act(()=>setLanguage('en'));
  fireEvent.click(screen.getByText('Add results'));
  await screen.findByText(/Choose runs with matching/);
  expect(screen.getByText('Point comparison')).toBeTruthy();
  expect(screen.queryByLabelText('Remove C')).toBeNull();
});
it('opens two historical runs without choosing pH on behalf of the user',async()=>{
  setLanguage('en');invoke.mockResolvedValue(response);
  render(<RunComparison path="/a" initialPaths={['/a','/b']} onClose={()=>{}}/>);
  const select=await screen.findByLabelText('Quantity') as HTMLSelectElement;
  expect(select.value).toBe('');
  expect(screen.queryByText('Point comparison')).toBeNull();
  fireEvent.change(select,{target:{value:'ppm_solution'}});
  await screen.findByText('Point comparison');
  expect(invoke.mock.calls.at(-1)?.[1].payload).toMatchObject({paths:['/a','/b'],metric:'ppm_solution',element:'Na'});
});
it('shows different physical conditions in the detailed position comparison',async()=>{
  setLanguage('en');
  const custom=structuredClone(response);
  custom.runs.forEach(r=>r.points.push({...r.points[0],x:2,...{different_tp:true}}));
  invoke.mockResolvedValue(custom);
  render(<RunComparison path="/a" recent={[{path:'/b',name:'Sample',opened_at:''}]} selection={{metric:'pH',cycle:2}} onClose={()=>{}}/>);
  fireEvent.change(screen.getByLabelText('Recent results'),{target:{value:'/b'}});
  await screen.findByText('Point comparison');
  expect(invoke.mock.calls.at(-1)?.[1].payload).toMatchObject({paths:['/a','/b'],metric:'pH',cycle:2});
  expect(screen.getAllByText(/T or P differs/).length).toBeGreaterThan(0);
  fireEvent.change(screen.getByLabelText('View'),{target:{value:'delta'}});
  expect(screen.queryByText('Show on chart')).toBeNull();
});

function mountPicker(unsupported=false){
 setLanguage('en');
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
 Object.assign(HTMLDialogElement.prototype,{showModal(this:HTMLDialogElement){this.open=true;},close(this:HTMLDialogElement){this.open=false;}});
 const onPlot=vi.fn(),onDetails=vi.fn();
 const chart=chartContext({
   quantities:[{metric:'molality',species:'Na+'},{metric:'ppm_solution',element:'Na'}],
   needsX:true,xAxis:'state:pH',xQuantity:{metric:unsupported?'unknown':'pH',pass:93,chartId:'ignored'}
 });
 const recent=[{path:'/base',name:'Base',opened_at:''},{path:'/a/A',name:'A',opened_at:''},
   {path:'/b/B',name:'B',opened_at:''},{path:'/file.html',name:'Saved',kind:'workspace' as const,opened_at:''}];
 const ui=render(<ChartRunPicker source="/base" recent={recent} selection={{metric:'molality',species:'Na+',cycle:3,chartId:'plot'}}
  chart={chart} onClose={()=>{}} onPlot={onPlot} onDetails={onDetails}/>);
 return {ui,onPlot,onDetails};
}
afterEach(()=>vi.unstubAllGlobals());
it('adds the chosen quantity for this round on the chart X axis and strips unrelated identifiers',async()=>{
 const {onPlot}=mountPicker();
 expect(screen.getAllByRole('checkbox')).toHaveLength(2);
 fireEvent.change(screen.getByLabelText('Compare quantity'),{target:{value:'1'}});
 fireEvent.click(screen.getByText('B'));fireEvent.click(screen.getByText('A'));
 invoke.mockResolvedValueOnce({runs:response.runs});
 fireEvent.click(screen.getByText('Add to chart (2)'));
 await waitFor(()=>expect(onPlot).toHaveBeenCalledWith(response.runs,{metric:'ppm_solution',element:'Na'}));
 expect(invoke).toHaveBeenCalledWith('simulation_call',{payload:{action:'overlay_runs',paths:['/base','/b/B','/a/A'],
   metric:'ppm_solution',element:'Na',cycle:3,x_quantity:{metric:'pH'}}});
});
it('does not substitute a different X when the chart quantity is unsupported',()=>{
 const {onDetails}=mountPicker(true);
 expect(screen.queryByText('Add to chart')).toBeNull();
 fireEvent.click(screen.getByText('A'));
 fireEvent.click(screen.getByText('Inputs and differences'));
 expect(onDetails).toHaveBeenCalledWith(['/base','/a/A'],{metric:'molality',species:'Na+'});
 expect(invoke).not.toHaveBeenCalled();
});
it('retains choices on error and ignores the result if the dialog was closed',async()=>{
 const {ui,onPlot}=mountPicker();
 fireEvent.click(screen.getByText('A'));
 invoke.mockRejectedValueOnce({diagnostic:'所选结果在该轮没有可配对的横纵轴数值。'});
 fireEvent.click(screen.getByText('Add to chart (1)'));
 expect((await screen.findByRole('alert')).textContent).toMatch(/both axes/);
 let complete!:(r:unknown)=>void;
 invoke.mockReturnValueOnce(new Promise(resolve=>{complete=resolve;}));
 fireEvent.click(screen.getByText('Add to chart (1)'));
 ui.unmount();
 await act(async()=>{complete({runs:response.runs});});
 expect(onPlot).not.toHaveBeenCalled();
});
