// @vitest-environment jsdom
import {cleanup,render} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import SimulationCode from './SimulationCode';
import {setLanguage} from './i18n';
const noop=vi.fn();
const props={document:{version:2 as const,cells:[{id:'transfers',title:'Reaction materials',description:'',source:'routes = []',baseline_source:'routes = []'},{id:'inventory',title:'Material allocation and inventory',description:'',source:'pass',baseline_source:'pass',kind:'execution' as const},{id:'process',title:'Reaction progress and material transfer',description:'',source:'pass',baseline_source:'pass',kind:'execution' as const}]},onChange:noop,disabled:false,visible:true,dirty:false,processing:false,issues:[],persisted:true,onApply:noop,onDiscard:noop,onRestore:noop,canRestore:false,custom:false,onResetProgram:noop};
afterEach(()=>{cleanup();setLanguage('zh-CN');});
it('labels and folds only unused standard diagram modules, and leaves custom execution semantics intact',()=>{
 setLanguage('en');const v=render(<SimulationCode {...props} calculationType="predominance"/>);
 expect(v.container.querySelector('#sim-code-transfers .sim-cell-heading')?.getAttribute('aria-expanded')).toBe('false');
 expect(v.container.querySelector('#sim-code-transfers')?.textContent).toContain('Not used by this diagram');
 expect(v.container.querySelector('#sim-code-process')?.textContent).toContain('Independent grid equilibria');
 expect(v.container.querySelector('#sim-code-process')?.classList.contains('is-inactive')).toBe(false);
 v.rerender(<SimulationCode {...props} custom calculationType="predominance"/>);expect(v.container.querySelector('.is-inactive')).toBeNull();
 v.rerender(<SimulationCode {...props} calculationType="reaction"/>);expect(v.container.querySelector('#sim-code-process')?.textContent).toContain('Reaction progress');
});
