// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {SimulationResults} from './SimulationResults';
import {simulationCall} from './simulation-api';
import {setLanguage} from './i18n';
import type {JobStatus,Result} from './simulation-types';

vi.mock('./simulation-api',()=>({simulationCall:vi.fn(),simulationError:(error:any)=>String(error)}));
beforeEach(()=>{setLanguage('en');vi.mocked(simulationCall).mockReset();});
afterEach(()=>{cleanup();setLanguage('zh-CN');});
const job={job_id:'old-run',status:'completed',completed:1,total:1,elapsed_seconds:1} as JobStatus;
const result=(name:string)=>({summary:[],species:[],metadata:{database:{name},process_balance:[]}} as unknown as Result);

for(const outcome of ['success','failure']){
  it.each(['close','switch','unmount','hide','external','newer progress','open workspace','reopen'])(`ignores obsolete run-details ${outcome} after %s`,async(action)=>{
    const pending:{resolve:(value:any)=>void;reject:(error:Error)=>void}[]=[];
    vi.mocked(simulationCall).mockImplementation(()=>new Promise((resolve,reject)=>pending.push({resolve,reject})));
    const props={job,visible:true,onError:vi.fn(),onNotice:vi.fn()};
    const view=render(<SimulationResults {...props}/>);
    fireEvent.click(screen.getByRole('button',{name:'Run details'}));
    expect(pending).toHaveLength(1);const old=pending[0];
    if(action==='close'||action==='reopen'){
      fireEvent.click(screen.getByRole('button',{name:'Run details'}));
      if(action==='reopen')fireEvent.click(screen.getByRole('button',{name:'Run details'}));
    }else if(action==='switch')view.rerender(<SimulationResults {...props} job={{...job,job_id:'new-run'}}/>);
    else if(action==='unmount')view.unmount();
    else if(action==='hide')view.rerender(<SimulationResults {...props} visible={false}/>);
    else if(action==='newer progress')view.rerender(<SimulationResults {...props} job={{...job,completed:2}}/>);
    else if(action==='open workspace')view.rerender(<SimulationResults {...props} workspaceRequest={{id:1,path:'/other.html'}}/>);
    else{
      const frame=screen.getByTitle('Results') as HTMLIFrameElement;
      const channel=JSON.parse(frame.srcdoc.match(/const hostChannel = ("[^";]+");/)![1]);
      act(()=>window.dispatchEvent(new MessageEvent('message',{source:frame.contentWindow,data:{channel,type:'external-dataset',name:'Other data'}})));
    }
    // Resolve the current request first to expose stale overwrites as well as errors.
    if(pending.length>1)await act(async()=>pending.at(-1)!.resolve(result('Current database')));
    await act(async()=>outcome==='success'?old.resolve(result('Obsolete database')):old.reject(new Error('Obsolete error')));
    expect(props.onError).not.toHaveBeenCalled();
    expect(screen.queryByText(/Obsolete database/)).toBeNull();
    if(pending.length>1)expect(screen.getByText(/Current database/)).toBeTruthy();
  });
}

it('still reports a failure from the currently open run details',async()=>{
  vi.mocked(simulationCall).mockRejectedValue(new Error('Current error'));
  const onError=vi.fn();render(<SimulationResults job={job} visible onError={onError} onNotice={()=>{}}/>);
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Run details'})));
  expect(onError).toHaveBeenCalledExactlyOnceWith('Error: Current error');
});

it('clears old details immediately while loading another run',async()=>{
  vi.mocked(simulationCall).mockResolvedValueOnce(result('Previous database')).mockImplementation(()=>new Promise(()=>{}));
  const props={job,visible:true,onError:vi.fn(),onNotice:vi.fn()};const view=render(<SimulationResults {...props}/>);
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Run details'})));
  expect(screen.getByText(/Previous database/)).toBeTruthy();
  view.rerender(<SimulationResults {...props} job={{...job,job_id:'next-run'}}/>);
  expect(screen.queryByText(/Previous database/)).toBeNull();
});
it('accepts analysis actions only for the visible, finished run and rejects stale or malformed export requests',async()=>{
  vi.mocked(simulationCall).mockImplementation(()=>new Promise(()=>{}));
  const props={job,visible:true,onError:vi.fn(),onNotice:vi.fn()};
  const view=render(<SimulationResults {...props}/>);
  const frame=screen.getByTitle('Results') as HTMLIFrameElement;
  const channel=JSON.parse(frame.srcdoc.match(/const hostChannel = ("[^";]+");/)![1]);
  const send=(extra:Record<string,unknown>)=>act(()=>{window.dispatchEvent(new MessageEvent('message',{
    source:frame.contentWindow,data:{channel,type:'measurements',runKey:job.job_id,...extra}
  }));});
  send({runKey:'elsewhere'});send({channel:'wrong'});send({type:'export-element',element:'../X'});
  view.rerender(<SimulationResults {...props} visible={false}/>);send({});
  view.rerender(<SimulationResults {...props} job={{...job,status:'running'}}/>);send({});
  expect(simulationCall).not.toHaveBeenCalled();
  view.rerender(<SimulationResults {...props}/>);send({metric:'molal',element:'Na'});
  expect(simulationCall).toHaveBeenCalledWith('run_information',{job_id:job.job_id});
  expect(screen.getByText('Add measurements')).toBeTruthy();
  view.rerender(<SimulationResults {...props} job={{...job,job_id:'new'}}/>);
  expect(screen.queryByText('Add measurements')).toBeNull();
});
