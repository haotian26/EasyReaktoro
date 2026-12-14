// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {parseRows,csvText,Plot,type Series} from './ResearchChart';
import {PropertyCurves} from './PropertyCurves';
import {DEFAULT_TRIAL_TP} from './database-reading';
import {ResultAnalysis} from './ResultAnalysis';
const invoke=vi.hoisted(()=>vi.fn());
vi.mock('@tauri-apps/api/core',()=>({invoke}));
afterEach(()=>{cleanup();invoke.mockReset();});
it('keeps signed and exponential numbers and rejects empty or nonnumeric cells',()=>{
 expect(parseRows('1e-8\t-23\r\n \n+2.0，.023',2)).toEqual([[1e-8,-23],[2,.023]]);
 for(const invalid of ['3,NaN','1e999,0','4，','\t1\t2','1\t2\t','2,3 kg','A,B', '1,2\n'.repeat(301)])
  expect(()=>parseRows(invalid,2)).toThrow();
 expect(csvText([['=1+1','"quoted"',-.01]])).toBe('"\'=1+1","""quoted""","-0.01"');
});
const points=[0,1,2].map(x=>({x,value:x===1?null:x,temperature_c:x,pressure_bar:2}));
const lines:Series[]=[{id:'a',name:'Water',points,reaction:''},{id:'b',name:'Gap',reaction:'',points:points.map(p=>({...p,value:null}))}];
it('breaks lines at gaps and keeps the last visible series available',()=>{
 const {container}=render(<Plot lines={lines} pairs={[]} xTitle="T" yTitle="G"/>);
 expect(container.querySelector('path')?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
 expect((screen.getByRole('button',{name:/Water/}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.change(screen.getByRole('slider'),{target:{value:1}});
 expect(screen.getByRole('button',{name:/Water/}).textContent).toContain('—');
});
it('ignores stale curve replies and isolates measurements by variable and fixed condition',async()=>{
 let finish:(v:any)=>void=()=>{};
 invoke.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 render(<PropertyCurves handleId="h" selected={[{id:'a',name:'Water'}]} initial={DEFAULT_TRIAL_TP}/>);
 fireEvent.click(screen.getByRole('checkbox'));
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'25,0'}});
 fireEvent.change(screen.getAllByRole('combobox')[0],{target:{value:'S0'}});
 await act(async()=>finish({series:lines,comparisons:[]}));
 expect(screen.queryByRole('img')).toBeNull();
 expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
 fireEvent.change(screen.getAllByRole('combobox')[0],{target:{value:'G0'}});
 expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('25,0');
 fireEvent.change(screen.getAllByRole('spinbutton')[2],{target:{value:'44'}});
 expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
});
it('requires an explicit metric, excludes solvent molality and handles repeated T and P',async()=>{
 invoke.mockResolvedValueOnce({species:['Na+','water'],solutes:['Na+'],successful:2,total:2,diagram:true,versions:{}})
  .mockResolvedValueOnce({statistics:{matched:0,unmatched:1},unit:'mol/kg H₂O',comparisons:[{a:25,b:1,observed:2,error:'ambiguous',candidates:2}]});
 render(<ResultAnalysis jobId="j" onClose={()=>{}}/>);
 const fields=await screen.findAllByRole('combobox');
 expect((fields[1] as HTMLSelectElement).value).toBe('');
 expect((fields[0] as HTMLSelectElement).value).toBe('position');
 fireEvent.change(fields[0],{target:{value:'conditions'}});
 fireEvent.change(fields[1],{target:{value:'molality'}});
 expect(screen.queryByRole('option',{name:'water'})).toBeNull();
 fireEvent.change(screen.getAllByRole('combobox')[2],{target:{value:'Na+'}});
 fireEvent.change(screen.getByRole('textbox'),{target:{value:'25,1,2'}});
 fireEvent.click(screen.getByRole('button',{name:'对照'}));
 await screen.findByText(/多个匹配点/);
 expect(screen.queryByRole('img')).toBeNull();
 expect(screen.getByText('行')).toBeTruthy();
 expect(invoke).toHaveBeenLastCalledWith('simulation_call',{payload:{action:'compare_observations',metric:'molality',species:'Na+',rows:[[25,1,2]],by:'conditions',job_id:'j'}});
 fireEvent.change(fields[0],{target:{value:'position'}});
 expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
});
