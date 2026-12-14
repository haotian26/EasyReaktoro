// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {useState} from 'react';
import {PredominanceSettings} from './PredominanceSettings';
import {defaultDiagram,diagramIssue,diagramProblems,changeDiagramAxis} from './simulation-diagram';
import {DEFAULT_CONFIG,readConfig,type Config,type SimSpecies} from './simulation-types';
import {setLanguage} from './i18n';
const items:SimSpecies[]=[{name:'H2O',formula:'H2O',charge:0,elements:['H','O'],phase:'aqueous',is_water:true,disabled:false,reason:'',ion_size:null},{name:'Cl-',formula:'Cl-',charge:-1,elements:['Cl'],phase:'aqueous',is_water:false,disabled:false,reason:'',ion_size:null},{name:'CO2',formula:'CO2',charge:0,elements:['C','O'],phase:'aqueous',is_water:false,disabled:false,reason:'',ion_size:null}];
const make=()=>{const config=structuredClone(DEFAULT_CONFIG);config.species=items.map(s=>s.name);config.calculation_type='predominance';config.diagram=defaultDiagram(config,items);return config;};
afterEach(()=>{cleanup();setLanguage('zh-CN');});
it('preserves both workflows and incomplete numeric drafts through serialization',()=>{const c=make();c.diagram!.x.min=NaN;const read=readConfig(c,{allowDraft:true});expect(read.calculation_type).toBe('predominance');expect(read.points).toEqual(c.points);expect(Number.isNaN(read.diagram!.x.min)).toBe(true);expect(()=>readConfig(c)).toThrow();});
it('rejects duplicated controls, redox aliases and oversized grids',()=>{setLanguage('en');const c=make();c.diagram!.y={...c.diagram!.x};expect(diagramIssue(c,items)).toMatch(/different quantities/);c.diagram!.x.variable='eh';c.diagram!.y.variable='pe';expect(diagramIssue(c,items)).toMatch(/different quantities/);c.diagram!.y.variable='temperature';c.diagram!.x.count=201;c.diagram!.y.count=201;expect(diagramIssue(c,items)).toMatch(/resolution/);});
it('changes a generic axis directly and retains the temperature fixed value',()=>{setLanguage('en');let observed:Config=make();function Harness(){const[c,set]=useState(observed);observed=c;return <PredominanceSettings config={c} items={items} patch={p=>set({...c,...p})}/>;}render(<Harness/>);fireEvent.change(screen.getByLabelText('X axis'),{target:{value:'composition'}});expect(screen.getByLabelText('X axis composition')).toBeTruthy();expect(observed.diagram!.x.variable).toBe('composition');fireEvent.change(screen.getByLabelText('Y axis'),{target:{value:'eh'}});expect(screen.getByLabelText('Fixed condition 1 value')).toHaveProperty('value','25');expect(observed.points).toEqual(DEFAULT_CONFIG.points);});
it('shows explicit charge compensation and only selected aqueous ions',()=>{setLanguage('en');render(<PredominanceSettings config={make()} items={items} patch={vi.fn()}/>);const select=screen.getByLabelText('Charge-balancing species');expect(select).toHaveProperty('value','Cl-');expect([...select.querySelectorAll('option')].map(o=>o.value)).toEqual(['','Cl-']);});

it('preserves species ranges, logarithmic spacing and drafts when switching variables or saving',()=>{
 const c=make();let d=c.diagram!;d.x={variable:'activity',species:'Cl-',min:1e-6,max:.1,count:17,scale:'log'};
 d=changeDiagramAxis(d,'x',{variable:'activity',species:'CO2'});
 expect(d.x).toEqual({variable:'activity',species:'CO2',min:1e-6,max:.1,count:17,scale:'log'});
 d=changeDiagramAxis(d,'x',{variable:'ph'});d.x.min=NaN;
 d=changeDiagramAxis(d,'x',{variable:'activity',species:'Cl-'});
 expect(d.x.species).toBe('CO2');expect(d.x.min).toBe(1e-6);expect(d.x.max).toBe(.1);
 const saved=readConfig(restoreDraft(JSON.parse(JSON.stringify(encodeDraft({...c,diagram:d})))),{allowDraft:true});
 d=changeDiagramAxis(saved.diagram!,'x',{variable:'ph'});expect(Number.isNaN(d.x.min)).toBe(true);
});
it('ignores a covered fixed draft, keeps it unchanged, and locates it when it becomes active',()=>{
 setLanguage('en');let observed=make();observed.materials[0].inputs=[{species:'H2O',amount:1,unit:'kg'}];observed.diagram!.fixed[0].value=NaN;
 function Harness(){const[c,set]=useState(observed);observed=c;return <PredominanceSettings config={c} items={items} patch={p=>set({...c,...p})}/>;}
 render(<Harness/>);expect(screen.queryByLabelText('Fixed condition 1 value')).toBeNull();expect(diagramProblems(observed,items)).toEqual([]);
 fireEvent.change(screen.getByLabelText('Y axis'),{target:{value:'eh'}});
 const input=screen.getByLabelText('Fixed condition 1 value');expect(input.getAttribute('aria-invalid')).toBe('true');
 Element.prototype.scrollIntoView=vi.fn();fireEvent.click(screen.getByRole('button',{name:'Fixed condition 1: Enter a value.'}));expect(document.activeElement).toBe(input);
 fireEvent.change(screen.getByLabelText('Y axis'),{target:{value:'temperature'}});expect(diagramProblems(observed,items)).toEqual([]);expect(Number.isNaN(observed.diagram!.fixed[0].value)).toBe(true);
});
it('offers only unused fixed variables and keeps active composition overrides distinct from base portions',()=>{
 setLanguage('en');const c=make();c.materials[0].inputs=[{species:'H2O',amount:1,unit:'kg'}];const patch=vi.fn();
 render(<PredominanceSettings config={c} items={items} patch={patch}/>);
 const select=screen.getByLabelText('Add fixed condition'),options=[...select.querySelectorAll('option')].map(o=>o.value);
 expect(options).not.toContain('ph');expect(options).not.toContain('temperature');expect(options).not.toContain('pressure');
 fireEvent.change(select,{target:{value:'eh'}});expect(patch.mock.calls[0][0].diagram.fixed.at(-1)).toEqual({variable:'eh',value:0});
 c.diagram!.x={variable:'composition',material_id:c.materials[0].id,min:.1,max:2,count:3,scale:'linear'};c.diagram!.compositions[c.materials[0].id]=NaN;
 expect(diagramProblems(c,items)).toEqual([]);expect(()=>readConfig(c)).not.toThrow();c.diagram!.x={variable:'ph',min:2,max:12,count:3,scale:'linear'};
 expect(diagramProblems(c,items).some(p=>p.field==='composition-'+c.materials[0].id)).toBe(true);
});
it('shows actual base amounts in diagram mode even when a retained reaction schedule overrides them',()=>{
 setLanguage('en');const c=make();c.materials[0].inputs=[{species:'H2O',amount:1,unit:'kg'}];c.schedule=defaultSchedule();
 c.schedule.parameters.push({id:'reaction-water',target:{kind:'material_amount',material_id:c.materials[0].id,species:'H2O'},value:{mode:'fixed',value:5}});
 render(<SimulationMaterials config={c} items={items} patch={vi.fn()} disabled={false} onError={vi.fn()}/>);
 const input=screen.getByLabelText('H2O input amount') as HTMLInputElement;expect(input.value).toBe('1');expect(input.disabled).toBe(false);
 expect(screen.queryByText('General settings')).toBeNull();expect(screen.getByText(/Set the portions at each node in Diagram setup/)).toBeTruthy();
});

import {encodeDraft,restoreDraft} from './draft-json';
import {defaultSchedule} from './simulation-schedule';
import {SimulationMaterials} from './SimulationSpecies';
import {setupSteps} from './simulation-guidance';

it('restores remembered bounds without reusing a target now controlled by the other axis',()=>{
 const c=make();let d=c.diagram!;d.x={variable:'activity',species:'Cl-',min:1e-6,max:.1,count:17,scale:'log'};
 d=changeDiagramAxis(d,'x',{variable:'ph'});d.y={variable:'activity',species:'Cl-',min:1e-5,max:.01,count:11,scale:'log'};
 d=changeDiagramAxis(d,'x',{variable:'activity',species:'CO2'});expect(d.x.species).toBe('CO2');expect([d.x.min,d.x.max,d.x.count,d.x.scale]).toEqual([1e-6,.1,17,'log']);
});

it.each(['en','zh-CN'] as const)('rejects empty effective feeds in %s without counting excluded compositions',language=>{
 setLanguage(language);const c=make();c.activity_model='ideal';c.materials[0].inputs=[{species:'H2O',amount:1,unit:'kg'}];
 c.materials.push({id:'empty',name:'Empty',inputs:[]});c.diagram!.compositions={initial:0,empty:1};
 const message=language==='en'?'No material is supplied':'当前设置没有实际投料';
 expect(diagramProblems(c,items).find(p=>p.field==='compositions')?.message).toContain(message);
 expect(setupSteps(c,items,{handle_id:'db',kind:'rtdb',dirty:false}).find(s=>s.id==='conditions')?.issue).toContain(message);
 c.materials[1].inputs=[{species:'H2O',amount:0,unit:'kg'}];
 expect(diagramProblems(c,items).find(p=>p.field==='compositions')?.message).toContain(message);
 c.diagram!.compositions.initial=1;expect(diagramProblems(c,items)).toEqual([]);
 c.diagram!.compositions.initial=0;c.diagram!.fixed.push({variable:'composition',material_id:'initial',value:1});
 expect(diagramProblems(c,items)).toEqual([]);
 c.diagram!.fixed.at(-1)!.value=0;c.diagram!.x={variable:'composition',material_id:'initial',min:.1,max:1,count:3,scale:'linear'};
 expect(diagramProblems(c,items)).toEqual([]);
});

it('checks actual solvent inputs and still allows mineral-only systems',()=>{
 setLanguage('en');const c=make();c.materials[0].inputs=[{species:'H2O',amount:1,unit:'kg'}];
 c.materials.push({id:'solute',name:'Solute',inputs:[{species:'CO2',amount:.001,unit:'mol'}]});c.diagram!.compositions={initial:0,solute:1};
 expect(diagramProblems(c,items).find(p=>p.field==='compositions')?.message).toContain('no water solvent');
 const quartz:SimSpecies={...items[2],name:'Quartz',formula:'SiO2',phase:'mineral',elements:['Si','O']};
 c.species=['Quartz'];c.materials=[{id:'rock',name:'Rock',inputs:[{species:'Quartz',amount:1,unit:'mol'}]}];c.diagram!.view='assemblage';c.diagram!.compositions={rock:1};
 c.diagram!.x={variable:'pressure',min:1,max:10,count:3,scale:'linear'};
 expect(diagramProblems(c,[quartz])).toEqual([]);
});

it('keeps an unused amount draft ready through save/load and requires it when reused',()=>{
 setLanguage('en');let c=make();c.activity_model='ideal';c.materials[0].inputs=[{species:'H2O',amount:1,unit:'kg'}];
 c.materials.push({id:'draft',name:'Draft',inputs:[{species:'CO2',amount:NaN,unit:'mol'}]});c.diagram!.compositions.draft=0;
 const steps=()=>setupSteps(c,items,{handle_id:'db',kind:'rtdb',dirty:false});
 expect(diagramProblems(c,items)).toEqual([]);expect(steps().every(s=>!s.issue)).toBe(true);expect(steps()[1].detail).toBe('1 / 2 compositions supply material');
 c=readConfig(restoreDraft(JSON.parse(JSON.stringify(encodeDraft(c)))),{allowDraft:true});
 expect(Number.isNaN(c.materials[1].inputs[0].amount)).toBe(true);expect(steps().every(s=>!s.issue)).toBe(true);
 c.diagram!.compositions.draft=1;
 expect(diagramProblems(c,items).find(p=>p.field==='materials')?.message).toContain('Draft · CO2');
 expect(steps()[1].issue).toContain('Draft · CO2');
 c.diagram!.fixed.push({variable:'composition',material_id:'draft',value:0});
 expect(diagramProblems(c,items)).toEqual([]);expect(steps().every(s=>!s.issue)).toBe(true);
 c.diagram!.x={variable:'composition',material_id:'draft',min:0,max:2,count:3,scale:'linear'};
 expect(diagramProblems(c,items).find(p=>p.field==='materials')?.message).toContain('Draft · CO2');
 const navigate=vi.fn();render(<PredominanceSettings config={c} items={items} patch={vi.fn()} onNavigate={navigate}/>);
 fireEvent.click(screen.getByRole('button',{name:/Initial composition: Enter a nonnegative input amount for Draft/}));
 expect(navigate).toHaveBeenCalledWith('materials');expect(Number.isNaN(c.materials[1].inputs[0].amount)).toBe(true);
});
