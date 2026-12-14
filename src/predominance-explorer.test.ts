import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {afterEach,expect,it,vi} from 'vitest';
import {embeddedExplorer} from './explorer-shell';
const windows:any[]=[];
function setup(){const html=embeddedExplorer('diagram-test','en'),dom=new JSDOM(html,{runScripts:'outside-only',pretendToBeVisual:true,url:'https://example.invalid/'}),w=dom.window as any;windows.push(w);const parent={postMessage:vi.fn()};Object.defineProperty(w,'parent',{value:parent});w.ResizeObserver=class{observe(){} disconnect(){}};w.matchMedia=()=>({matches:false,addEventListener:vi.fn()});w.HTMLElement.prototype.scrollIntoView=vi.fn();w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};const script=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)![1];vm.runInContext(script+';globalThis.qa={install,buildModel,state:()=>state,render,renderDiagram,showResultsHome,resumeResults,setXAxis,readFiles,categories:diagramCategories,receive:p=>receiveHostMessage({source:parent,data:{channel:hostChannel,...p}})};',dom.getInternalVMContext());return {w,qa:w.qa,parent};}
function payload(){return {format:'result-explorer-1',name:'Carbon map',metadata:{diagram:{version:1,view:'aqueous',element:'C',x:{variable:'ph',min:4,max:8,count:2,scale:'linear'},y:{variable:'temperature',min:25,max:50,count:2,scale:'linear'},species_composition:{CO2:{C:1},Dimer:{C:2},Calcite:{C:1}},mineral_threshold_mol:1e-10,fixed:[{variable:'pressure',value:700}],compositions:{initial:1},material_names:{initial:'Carbon water'}}},key_columns:['run_index'],summary:{columns:['run_index','pass','step','temperature_c','pressure_bar','diagram_ix','diagram_iy','diagram_x','diagram_y','diagram_status','diagram_error','pH','Eh_V','max_component_balance_error_mol'],rows:[[0,1,1,25,1,0,0,4,25,'ok','',4,.1,1e-14],[1,1,2,25,1,1,0,8,25,'ok','',8,.1,1e-14],[2,2,1,50,1,0,1,4,50,'failed','Test failure',null,null,null],[3,2,2,50,1,1,1,8,50,'ok','',8,.1,1e-14]]},species_tables:[{columns:['run_index','species','phase_type','amount_mol'],rows:[[0,'CO2','aqueous',1],[0,'Dimer','aqueous',.1],[0,'Calcite','mineral',1],[1,'CO2','aqueous',.4],[1,'Dimer','aqueous',.3],[1,'Calcite','mineral',0],[2,'CO2','aqueous',null],[2,'Dimer','aqueous',null],[2,'Calcite','mineral',null],[3,'CO2','aqueous',1],[3,'Dimer','aqueous',.5],[3,'Calcite','mineral',1]]}]};}
afterEach(()=>windows.splice(0).forEach(w=>w.close()));
it('renders all cells including a failure without filling it with a species',()=>{const{w,qa}=setup();qa.install(payload());expect(w.document.querySelectorAll('[data-diagram-node]').length).toBe(4);expect(w.document.querySelector('[data-diagram-node="2"]').getAttribute('fill')).toContain('diagram-failed');expect(w.getComputedStyle(w.document.querySelector('.workspace')).display).toBe('none');expect(qa.categories('aqueous','C')[1].names).toEqual(['Dimer']);expect(qa.categories('aqueous','C')[3].names).toEqual(['CO2','Dimer']);});
it('moves by actual X/Y coordinates and preserves selection across language changes',()=>{const{w,qa}=setup();qa.install(payload());w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));expect(qa.state().diagramIndex).toBe(1);w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));expect(qa.state().diagramIndex).toBe(3);qa.state().diagramView='assemblage';qa.receive({type:'appearance',language:'zh-CN'});expect(qa.state().diagramIndex).toBe(3);expect(qa.state().diagramView).toBe('assemblage');expect(w.document.querySelector('.diagram-result h2').textContent).toBe('矿物组合');});
it('restores map mode and selected node from an exported workspace view',()=>{const{w,qa}=setup();qa.install({...payload(),view:{diagramIndex:2,diagramView:'assemblage',diagramProfiles:false}});expect(w.document.querySelector('.diagram-point').textContent).toContain('Test failure');expect(w.document.querySelector('.diagram-point table')).toBeNull();w.document.getElementById('show-profiles').click();expect(w.document.body.dataset.diagramMap).toBe('false');w.document.getElementById('show-grid').click();expect(qa.state().diagramIndex).toBe(2);});
it('rejects invalid imported grid metadata before replacing the current model',()=>{const{qa}=setup();qa.install(payload());const bad=payload();bad.metadata.diagram.x.count=0;expect(()=>qa.buildModel(bad)).toThrow(/diagram/);});
it('opens a true X profile at the selected Y and keeps the physical point when returning to the map',()=>{
 const{w,qa}=setup();qa.install(payload());w.document.querySelector('[data-diagram-node="3"]').dispatchEvent(new w.MouseEvent('click',{bubbles:true}));
 w.document.getElementById('show-profiles').click();const snap=w.ResultExplorer.getSnapshot();
 expect(snap.state.axis).toBe('diagram_x');expect(snap.state.pathAxis).toBe('diagram_x');expect(snap.state.browseKey).toBe('diagram_y');
 expect(snap.xValues.map((x:any)=>x.value)).toEqual([4,8]);expect(snap.activePoint.run_index).toBe(3);expect(snap.state.charts[0].selectedSpecies).toHaveLength(2);
 expect(w.document.getElementById('x-axis').selectedOptions[0].textContent).toBe('pH');expect(w.document.getElementById('browse-axis').selectedOptions[0].textContent).toBe('Temperature');
 expect(w.document.getElementById('plot-scope').selectedOptions[0].textContent).toBe('Current slice + pinned');
 w.document.getElementById('previous-point').click();w.document.getElementById('show-grid').click();expect(qa.state().diagramIndex).toBe(2);
 w.document.getElementById('show-profiles').click();qa.setXAxis('diagram_y');expect(w.ResultExplorer.getSnapshot().xValues.map((x:any)=>x.value)).toEqual([25,50]);
 expect(w.ResultExplorer.getSnapshot().activePoint.run_index).toBe(2);w.document.getElementById('show-grid').click();expect(qa.state().diagramIndex).toBe(2);
});
it('hides map and view tabs at Results home, ignores hidden navigation, then restores the same map',()=>{
 const{w,qa}=setup();qa.install(payload());qa.state().diagramIndex=1;qa.render();qa.showResultsHome();
 for(const id of ['diagram-view','diagram-toggle'])expect(w.getComputedStyle(w.document.getElementById(id)).display).toBe('none');
 w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));expect(qa.state().diagramIndex).toBe(1);
 qa.receive({type:'appearance',language:'zh-CN'});expect(w.getComputedStyle(w.document.getElementById('diagram-view')).display).toBe('none');
 qa.resumeResults();expect(w.getComputedStyle(w.document.getElementById('diagram-view')).display).not.toBe('none');expect(qa.state().diagramIndex).toBe(1);
});
it('keeps readouts user-selected, preserves them in a workspace, and displays effective fixed conditions',()=>{
 const{w,qa}=setup();qa.install(payload());expect(w.document.querySelector('.diagram-readout-values')).toBeNull();expect(w.document.querySelector('.diagram-conditions').textContent).toContain('Pressure / bar = 700');
 expect(w.document.querySelector('.diagram-conditions').textContent).toContain('Carbon water × 1');
 const checkbox=w.document.querySelector('[data-diagram-readout="Eh_V"]');checkbox.click();expect(w.document.querySelector('.diagram-readout-values').textContent).toContain('Eh / V');
 const view=JSON.parse(JSON.stringify(qa.state()));qa.install({...payload(),view});expect(w.document.querySelector('[data-diagram-readout="Eh_V"]').checked).toBe(true);
 expect(w.document.querySelector('.diagram-readout-values').textContent).not.toContain('pH');
 w.document.getElementById('show-profiles').click();qa.state().charts[0].selectedSpecies=[];w.document.getElementById('show-grid').click();w.document.getElementById('show-profiles').click();expect(qa.state().charts[0].selectedSpecies).toEqual([]);
});
it('exports an SVG with full dimensions, a wrapped legend and the fixed conditions',async()=>{
 const{w,qa,parent}=setup();qa.install(payload());w.document.getElementById('diagram-export-svg').click();
 await vi.waitFor(()=>expect(parent.postMessage.mock.calls.some(([m]:any)=>m.type==='download')).toBe(true));
 const message=parent.postMessage.mock.calls.find(([m]:any)=>m.type==='download')![0],svg=Buffer.from(message.data,'base64').toString();
 expect(svg).toContain('width="800" height="');expect(svg).toContain('Pressure / bar = 700');expect(svg).toContain('Carbon water × 1');expect(svg).toContain('Grid-approximated boundaries');qa.receive({type:'download-result',id:message.id,ok:true});
});

it('rejects malformed optional condition metadata without replacing the current result',()=>{const{qa,w}=setup();qa.install(payload());for(const field of ['fixed','compositions','material_names']){const bad:any=payload();bad.metadata.diagram[field]=42;expect(()=>qa.install(bad)).toThrow(/diagram/);expect(w.document.querySelector('.diagram-result h2').textContent).toBe('C · Aqueous species predominance');}});
it('keeps labels in the painted area of coarse edge cells and away from axis ticks',()=>{
 const {w,qa}=setup(),data=payload();
 data.species_tables[0].rows[4][3]=.1;
 data.species_tables[0].rows[10][3]=.1;
 qa.install(data);
 const label=w.document.querySelector('#diagram-svg .diagram-region-label');
 expect(label.textContent).toBe('CO2');
 expect(Number(label.getAttribute('x'))).toBeGreaterThan(90);
 expect(Number(label.getAttribute('y'))).toBeGreaterThan(35);
 expect(Number(label.getAttribute('y'))).toBeLessThan(505);
});
