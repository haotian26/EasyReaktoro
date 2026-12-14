// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,renderHook,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {setLanguage} from './i18n';
import {groupHistory} from './HistoryGroups';
import {ResultHistory} from './ResultHistory';
import {useResultHistory} from './result-history';

const mocks=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke:mocks.invoke}));
afterEach(()=>{cleanup();setLanguage('zh-CN');mocks.invoke.mockReset();});
const entries=[
  {name:'Sample one',path:'/root/A',project:{name:'Nb study',id:'a'},database:'Test DB',opened_at:''},
  {name:'Sample two',path:'/root/B',project:{name:'Nb study',id:'b'},opened_at:''},
  {name:'Old run',path:'/path/legacy',opened_at:''},
  {name:'Sample three',path:'/root/C',project:{name:'Nb study',id:'a'},opened_at:''},
];
const props={loading:false,error:'',busy:false,running:false,onClose:vi.fn(),onOpen:vi.fn(),onForget:vi.fn()};

it('groups by stable project ID, preserves recency within a group, and retains malformed legacy entries',()=>{
  const list=[...entries,{...entries[0],project:{id:'',name:'Broken'}}];
  const grouped=groupHistory(list,'',e=>[e.name]);
  expect(grouped.map(g=>[g.id,g.count])).toEqual([['a',2],['b',1],['',2]]);
  expect(grouped[0].rows.map(r=>r.path)).toEqual(['/root/A','/root/C']);
  expect(groupHistory(list,'  Nb  three  ',e=>[e.name])[0].rows).toEqual([entries[3]]);
  expect(groupHistory(list,'broken',e=>[e.name]).flatMap(g=>g.rows)).toHaveLength(0);
});

it('combines project selection and search, keeps selection across language changes, and recovers when a project disappears',()=>{
  const view=render(<ResultHistory {...props} entries={entries}/>);
  expect(screen.getAllByRole('heading',{level:3}).map(h=>h.textContent)).toEqual(['Nb study · a2','Nb study · b1','未分配项目1']);
  fireEvent.change(screen.getByLabelText('按项目筛选'),{target:{value:':a'}});
  expect(screen.queryByText('Sample two')).toBeNull();
  fireEvent.change(screen.getByLabelText('搜索结果历史'),{target:{value:' nb   DB '}});
  expect(screen.getByText('Sample one')).toBeTruthy();
  expect(screen.queryByText('Sample three')).toBeNull();
  act(()=>setLanguage('en'));
  expect((screen.getByLabelText('Filter by project') as HTMLSelectElement).value).toBe(':a');
  fireEvent.change(screen.getByLabelText('Search result history'),{target:{value:''}});
  fireEvent.change(screen.getByLabelText('Filter by project'),{target:{value:':'}});
  expect(screen.getByText('Old run')).toBeTruthy();
  expect(screen.queryByText('Sample one')).toBeNull();
  view.rerender(<ResultHistory {...props} entries={entries.filter(e=>e.project)}/>);
  expect(screen.getByText('Sample two')).toBeTruthy();
  expect((screen.getByLabelText('Filter by project') as HTMLSelectElement).value).toBe('*');
});

it('fetches saved project identity only when requested and keeps it on solver updates',async()=>{
  mocks.invoke.mockImplementation(async(_cmd,{payload})=>{
    const entry=payload.entry||{name:'run',path:'/saved',opened_at:''};
    return {entries:[payload.include_projects?{...entry,project:{name:'A',id:'saved'}}:entry]};
  });
  const hook=renderHook(({job,show})=>useResultHistory(job,show),{initialProps:{job:null as any,show:false}});
  await waitFor(()=>expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.entries[0].project).toBeUndefined();
  hook.rerender({job:null,show:true});
  await waitFor(()=>expect(hook.result.current.entries[0].project?.id).toBe('saved'));
  hook.rerender({show:true,job:{output_path:'/saved',name:'run',status:'running',completed:2,total:20}});
  await waitFor(()=>expect(hook.result.current.entries[0].completed).toBe(2));
  expect(hook.result.current.entries[0].project?.id).toBe('saved');
  const update=mocks.invoke.mock.calls.at(-1)![1].payload;
  expect(update.action).toBe('results_update');
  expect(update.entry.project).toBeUndefined();
  expect(update.include_projects).toBeFalsy();
});
it('compares saved runs in selection order and excludes workspaces and empty runs',()=>{
 setLanguage('en');
 const onCompare=vi.fn();
 const items=[{name:'A',path:'/a',opened_at:''},{name:'B',path:'/b',opened_at:''},{name:'Empty',path:'/c',completed:0,opened_at:''},{name:'Workspace',path:'/d',kind:'workspace' as const,opened_at:''}];
 render(<ResultHistory entries={items} loading={false} error="" busy={false} running={false} onCompare={onCompare} onOpen={vi.fn()} onForget={vi.fn()} onClose={vi.fn()}/>);
 expect(screen.getAllByRole('checkbox')).toHaveLength(2);
 fireEvent.click(screen.getByLabelText('Compare B'));
 fireEvent.click(screen.getByLabelText('Compare A'));
 fireEvent.click(screen.getByText(/Compare runs · 2/));
 expect(onCompare).toHaveBeenCalledWith(['/b','/a']);
});
