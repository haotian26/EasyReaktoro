// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {Maintenance, type MaintenanceView} from './Maintenance';
import {setLanguage} from './i18n';

const {invoke}=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke}));
const species=[{name:'Alpha',id:'a'},{name:'Beta',id:'b'}];
const link={id:'link',text:'Example (2020)',doi:'10.1234/test',variants:1,species};
const review={token:'reviewed',changes:[{...species[0],event:'updated',
  fields:[{field:['model','parameters','G298'],unit:'J/mol',before:-400,after:-390}]}]};
const mount=(view:MaintenanceView)=>{
  const applied=vi.fn();
  render(<Maintenance handleId="active" database="Sample" view={view} checked={species}
    pick={async()=>'source.rtdb'} onClose={()=>{}} onApplied={applied}/>);
  return applied;
};
const preview=()=>fireEvent.click(screen.getByRole('button',{name:'Preview changes'}));
beforeEach(()=>{setLanguage('en');invoke.mockReset();});
afterEach(cleanup);

it('scopes a shared citation to the current species and submits just the approved token',async()=>{
  invoke.mockResolvedValueOnce({items:[link]}).mockResolvedValueOnce(review)
    .mockResolvedValueOnce({updated:1,added:0,summary:{dirty:true}});
  const applied=mount({kind:'references',...species[0]});
  expect((await screen.findByRole('checkbox',{name:'Alpha'}) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole('checkbox',{name:'Beta'}) as HTMLInputElement).checked).toBe(false);
  fireEvent.change(screen.getByDisplayValue('Example (2020)'),{target:{value:'Example (2021)'}});
  preview();
  const button=await screen.findByRole('button',{name:/Apply changes/});
  expect(invoke.mock.calls[1][1].payload).toMatchObject({ids:['a'],reference:'link',operation:'correct',text:'Example (2021)'});
  expect(screen.getByText(/G298 · J\/mol/)).toBeTruthy();
  fireEvent.click(button);
  await waitFor(()=>expect(applied).toHaveBeenCalledWith({dirty:true},1));
  expect(invoke.mock.calls[2]).toEqual(['rtdb_maintain',{handleId:'active',payload:{action:'apply',token:'reviewed'}}]);
});

it('does not offer another record for editing when the current species has no references',async()=>{
  invoke.mockResolvedValueOnce({items:[link]});
  mount({kind:'references',id:'unrelated',name:'Gamma'});
  await screen.findByText('No matching citations.');
  expect(screen.queryByText('Example (2020)')).toBeNull();
  expect((screen.getByRole('button',{name:'Preview changes'}) as HTMLButtonElement).disabled).toBe(true);
});

it('keeps blocked proposals read-only and requests only checked rows for batch changes',async()=>{
  invoke.mockResolvedValueOnce({items:[]}).mockResolvedValueOnce({changes:[],missing:['Parent']});
  mount({kind:'bulk'});
  await waitFor(()=>expect(invoke).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('checkbox',{name:'Beta'}));
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'tag'}});
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Group'}});
  preview();
  await screen.findByText('Parent');
  expect(screen.queryByRole('button',{name:/Apply changes/})).toBeNull();
  expect(invoke.mock.calls[1][1].payload).toMatchObject({ids:['a'],operation:'tag',value:'Group'});
});

it('lists incoming differences first and excludes calculation conflicts from bulk selection',async()=>{
  const items=['local','equal','new','metadata','conflict','identity','renamed'].map(kind=>({name:kind,kind,formula:'H2O',state:'Aqueous'}));
  invoke.mockResolvedValueOnce({items,revision:'rev',source:'Other'}).mockResolvedValueOnce(review)
    .mockRejectedValueOnce({code:'REVIEW_REQUIRED',diagnostic:'数据或选择已变化，请重新预览。'});
  mount({kind:'merge'});
  fireEvent.click(screen.getByRole('button',{name:'Choose database'}));
  fireEvent.click(await screen.findByRole('button',{name:/Select new and metadata/}));
  expect(screen.queryByRole('checkbox',{name:'Merge local'})).toBeNull();
  expect((screen.getByRole('checkbox',{name:'Merge conflict'}) as HTMLInputElement).checked).toBe(false);
  expect((screen.getByRole('checkbox',{name:'Merge identity'}) as HTMLInputElement).disabled).toBe(true);
  preview();
  const apply=await screen.findByRole('button',{name:/Apply changes/});
  expect(invoke.mock.calls[1][1].payload).toMatchObject({names:['new','metadata'],revision:'rev',path:'source.rtdb'});
  fireEvent.click(apply);
  await screen.findByText(/The records or selection changed/);
  expect((apply as HTMLButtonElement).disabled).toBe(true);
});

it('puts overwrites first and lists only populated values for new records',async()=>{
  invoke.mockResolvedValueOnce({...review,changes:[
    {id:'c',name:'Added',event:'added',formula:'H2O',state:'Aqueous',fields:[
      {field:['name'],after:'Added'},{field:['tags'],after:[]},{field:['charge'],after:0}]},
    ...review.changes]});
  mount({kind:'restore',name:'Alpha',version:'snapshot',id:'a'});
  await screen.findByText('New value');
  expect(document.querySelector('.change-events details[open] strong')?.textContent).toBe('Alpha');
  expect(screen.queryByText('Tags')).toBeNull();
  expect(screen.getByText('0')).toBeTruthy();
});
