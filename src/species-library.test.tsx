// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {invoke} from '@tauri-apps/api/core';
import {CompareSpecies,parameterRows,reactionText} from './CompareSpecies';
import {batchChoices} from './SimulationSpecies';
import {cleanFilters,matchingIds,families} from './species-library';
import {DEFAULT_TRIAL_TP} from './database-reading';
import type {SimSpecies} from './simulation-types';

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}));
afterEach(()=>{cleanup();vi.clearAllMocks()});
const row={id:'1',name:'A',formula:'H2',charge:0,state:'Aqueous',requires:false,used:true,dates:{entered:'2026-02-01'}};
const items=[row,{...row,id:'2',name:'B',requires:true},{...row,id:'3',name:'C',state:'Gas',dates:{}}];
it('intersects groups, date bounds and link filters before paging',()=>{
  const filters={...cleanFilters(),since:'2026-02-01',until:'2026-02-01'};
  expect(matchingIds(filters,items,[])).toEqual(['1','2']);
  expect(matchingIds({...filters,relation:'requires'},items,[],['1','3'])).toEqual([]);
  expect(matchingIds({...filters,relation:'requires'},items,[])).toEqual(['2']);
  expect(matchingIds({...filters,dateField:'modified'},items,[])).toEqual([]);
  expect(matchingIds({...filters,relation:'similar'},items,[])).toEqual(['1','2']);
  expect(matchingIds({...cleanFilters(),relation:'issues'},items,[{species:'B',severity:'warning',code:'x',message:'!'}])).toEqual(['2']);
  expect(matchingIds({...cleanFilters(),relation:'unavailable'},[...items,{...row,id:'4',unavailable:'Not supported'}],[])).toEqual(['4']);
  expect(matchingIds(cleanFilters(),items,[],[])).toEqual([]);
  expect(matchingIds(cleanFilters(),items,[])).toBeUndefined();
});
it('keeps different phases, charges and case separate when adding a group to a simulation',()=>{
  const records=[...items,{...row,name:'D',charge:1},{...row,name:'E',formula:'h2'},{...row,name:'F',disabled:true,formula:'H'}] as unknown as SimSpecies[];
  expect(families(records).size).toBe(5);
  expect(batchChoices(records,records,new Set())).toEqual({names:['C','D','E'],skipped:2});
  expect(batchChoices(records.slice(0,1),records,new Set(['B']))).toEqual({names:[],skipped:1});
  expect(batchChoices(records.slice(0,1),records,new Set())).toEqual({names:['A'],skipped:0});
});
it('never aligns two parameters differing by unit or by model',()=>{
  const param=(model:string,unit:string)=>[...parameterRows({model:{type:model,parameters:{a:2},units:{a:unit}}}).keys()][0];
  expect(new Set([param('A','J'),param('A','kJ'),param('B','J')]).size).toBe(3);
  expect(reactionText({name:'A',reaction:{reactants:{B:2,C:-1}},model:{auxiliary_reactants:[{name:'D',coefficient:1}]}})).toBe('2 B + D * → A + C');
});
it('rejects stale trials and shows a range error on the affected record only',async()=>{
  let finish!:(v:any)=>void;
  const late=new Promise(resolve=>finish=resolve);
  vi.mocked(invoke).mockImplementation(async(cmd,a:any)=>{
    if(cmd==='species_details')return {...items[Number(a.speciesId)-1],model:{type:'HKF'},valid_tp:a.speciesId==='2'?{temperature_K:[340,380]}:{}};
    if(cmd==='species_evaluate')return a.temperatureK<310?late:{properties:{G0:-124},units:{G0:'J/mol'}};
    throw Error(String(cmd));
  });
  render(<CompareSpecies handleId="test" selected={items.slice(0,2)} initial={DEFAULT_TRIAL_TP} onClose={()=>{}}/>);
  await screen.findByText('A');
  fireEvent.click(screen.getByText('同温压试算'));fireEvent.click(screen.getByText('计算性质'));
  fireEvent.change(screen.getByLabelText('试算温度 (°C)'),{target:{value:'50'}});
  fireEvent.click(screen.getByText('计算性质'));
  expect(await screen.findByText('-124')).toBeTruthy();
  expect(screen.getByText(/超出适用范围/)).toBeTruthy();
  await act(async()=>finish({properties:{G0:33333}}));
  expect(screen.queryByText('33333')).toBeNull();
  expect(vi.mocked(invoke).mock.calls.filter(([c])=>c==='species_evaluate').length).toBe(2);
  fireEvent.change(screen.getByLabelText('试算温度 (°C)'),{target:{value:'-300'}});
  fireEvent.click(screen.getByText('计算性质'));
  await waitFor(()=>expect(screen.queryByText('-124')).toBeNull());
  expect(screen.getByRole('alert').textContent).toContain('绝对零度');
});
