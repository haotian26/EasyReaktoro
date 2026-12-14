"""Independent scientific oracles and adversarial 2D-grid contracts."""
import copy
import json
import math
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
from tests.test_simulation_constraints import carbonate
from tests.test_simulation import reaktoro as r
from bridge.easyreaktoro_runtime.errors import BridgeError
from bridge.easyreaktoro_runtime.service import Service
from bridge.easyreaktoro_runtime.simulation import Simulation, normalize_config
from bridge.easyreaktoro_runtime.simulation_jobs import database_source, Jobs
from bridge.easyreaktoro_runtime.simulation_storage import records, explorer_payload
from bridge.easyreaktoro_runtime.simulation_program import validate_record, prepare_program
from bridge.easyreaktoro_runtime.simulation_code import render_code, parse_code
from bridge.easyreaktoro_runtime.simulation_diagram import axis_values, classify
from bridge.easyreaktoro_runtime.simulation_templates import load_settings


def diagram_config():
    c=carbonate()
    c.update(name='Carbon predominance',gas_model='ideal',balance_tolerance_mol=1e-10,ion_size_overrides={},allow_database_defaults=True,allow_recorded_assignments=True)
    c['materials'][0]['inputs'].append(dict(species='CO2(aq)', amount=.001, unit='mol'))
    c['calculation_type']='predominance'
    c['diagram']=dict(version=1, view='aqueous', element='C', x=dict(variable='ph',min=4.,max=12.,count=3,scale='linear'),y=dict(variable='temperature',min=25.,max=50.,count=2,scale='linear'),fixed=[dict(variable='temperature',value=25.),dict(variable='pressure',value=1.)],compositions={'initial':1.},charge_balance_species='Cl-',mineral_threshold_mol=1e-10)
    return c


class DiagramClassificationTests(unittest.TestCase):
    def test_stoichiometry_ties_and_empty_are_not_arbitrary_winners(self):
        records={'a':{'composition':{'C':2}},'b':{'composition':{'C':1}},'rock':{'composition':{'C':1}}}
        rows=[dict(species=n,amount_mol=a,phase_type=p) for n,a,p in [('a',.6,'aqueous'),('b',1,'aqueous'),('rock',100,'mineral')]]
        d=dict(view='aqueous',element='C')
        self.assertEqual(json.loads(classify(rows,d,records)[0]),['a'])
        self.assertAlmostEqual(classify(rows,d,records)[1],1.2/2.2)
        rows[0]['amount_mol']=.5
        self.assertEqual(json.loads(classify(rows,d,records)[0]),['a','b'])
        rows[0]['amount_mol']=rows[1]['amount_mol']=1e-30
        self.assertEqual(classify(rows,d,records),('',None))
        self.assertEqual(json.loads(classify(rows,dict(view='assemblage',mineral_threshold_mol=1e-10),records)[0]),['rock'])

    def test_log_grid_is_geometric_and_keeps_endpoints(self):
        self.assertEqual(axis_values(dict(count=3,min=1e-6,max=1e-2,scale='log')),[1e-6,1e-4,1e-2])


@unittest.skipIf(r is None,'External Reaktoro required')
class DiagramEquilibriumTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.service=Service();cls.handle=cls.service.handle(cls.service.open_official('SUPCRT','supcrtbl')['handle_id']);cls.source=database_source(cls.handle)
    @classmethod
    def tearDownClass(cls): cls.service.simulation_jobs.close()
    def run_cfg(self,c):
        sim=Simulation(dict(config=c,records=self.handle['records'],source=self.source));rows=[];meta=sim.run(rows.append);schemas={}
        for i,row in enumerate(rows):validate_record(row,i,schemas)
        return sim,rows,meta
    def test_carbonate_ph_temperature_and_independent_closed_oracle(self):
        c=diagram_config();_,rows,meta=self.run_cfg(c)
        self.assertTrue(all(row['summary']['diagram_status']=='ok' for row in rows),[row['summary']['diagram_error'] for row in rows])
        self.assertEqual([json.loads(row['summary']['diagram_category']) for row in rows[:3]],[['CO2(aq)'],['HCO3-'],['CO3-2']])
        for row in rows:
            p=row['summary'];self.assertAlmostEqual(p['pH'],p['diagram_x'],delta=1e-7)
            self.assertLess(p['max_component_balance_error_mol'],1e-10)
            charge=next(b for b in row['balances'] if b['component']=='charge');self.assertLess(abs(charge['output_mol']),1e-10)
            # Independent closed solve using the measured finite reservoir doses.
            db=r.SupcrtDatabase('supcrtbl');aq=r.AqueousPhase(r.StringList(c['species']));aq.setActivityModel(r.ActivityModelIdealAqueous());system=r.ChemicalSystem(db,aq)
            state=r.ChemicalState(system);state.setSpeciesAmounts(0.);state.temperature(p['temperature_c'],'celsius');state.pressure(1,'bar')
            for inp in c['materials'][0]['inputs']:state.set(inp['species'],inp['amount'],inp['unit'])
            import numpy as np
            matrix=np.vstack([np.asarray(system.formulaMatrixElements()),np.asarray(system.formulaMatrixCharge()).reshape(1,-1)])
            components=matrix @ np.asarray(state.speciesAmounts())
            names=[str(x.symbol()) for x in system.elements()]+['charge']
            for exchange in row['constraints']:
                vector={'H':1,'charge':1} if exchange['kind']=='ph' else {'Cl':1,'charge':-1}
                components+=np.array([vector.get(n,0) for n in names])*exchange['exchange_mol']
            specs=r.EquilibriumSpecs(system);specs.temperature();specs.pressure()
            conditions=r.EquilibriumConditions(specs);conditions.temperature(p['temperature_c'],'celsius');conditions.pressure(1,'bar');conditions.setInitialComponentAmounts(components)
            solver=r.EquilibriumSolver(specs);self.assertTrue(solver.solve(state,conditions).succeeded())
            for s in row['species']:self.assertAlmostEqual(s['amount_mol'],float(state.speciesAmount(s['species'])),delta=1e-9)
        self.assertEqual(meta['config']['diagram'],c['diagram'])
        self.assertEqual(meta['config']['schedule'],c['schedule'])
    def test_redox_grid_has_real_eh_and_charge_exchange(self):
        c=diagram_config();c['species']+=['Fe+2','Fe+3','FeCl+','FeCl+2'];c['materials'][0]['inputs'] += [dict(species='Fe+2',amount=1e-5,unit='mol'),dict(species='Cl-',amount=2e-5,unit='mol')]
        c['diagram']['element']='Fe';c['diagram']['x'].update(min=2,max=6);c['diagram']['y']=dict(variable='eh',min=.4,max=1.,count=3,scale='linear')
        _,rows,_=self.run_cfg(c)
        self.assertTrue(all(x['summary']['diagram_status']=='ok' for x in rows))
        self.assertGreater(len(set(x['summary']['diagram_category'] for x in rows)),1)
        for row in rows:
            s=row['summary'];self.assertAlmostEqual(s['Eh_V'],s['diagram_y'],delta=1e-7)
            for b in row['balances']:self.assertAlmostEqual(b['input_mol']+b['external_exchange_mol'],b['output_mol'],delta=1e-10)
            self.assertLess(abs(next(b['output_mol'] for b in row['balances'] if b['component']=='charge')),1e-10)
    def test_grid_nodes_are_independent_and_ignore_retained_reaction_flow(self):
        c=diagram_config();c['diagram']['x']=dict(variable='pressure',min=1,max=30,count=3,scale='linear')
        c['schedule']['rounds']=150;c['schedule']['positions']=100
        _,rows,_=self.run_cfg(c)
        self.assertEqual(len(rows),6)
        for row in rows:
            for s in row['species']:
                self.assertEqual(s['inlet_amount_mol'],next(x['inlet_amount_mol'] for x in rows[0]['species'] if x['species']==s['species']))
        c['diagram']['y'].update(min=50,max=75)
        _,other,_=self.run_cfg(c)
        for i in range(3):
            for a,b in zip(rows[i+3]['species'],other[i]['species']):self.assertAlmostEqual(a['amount_mol'],b['amount_mol'],delta=1e-12)
    def test_failure_is_null_cell_and_later_nodes_continue(self):
        c=diagram_config();original=Simulation.solve
        def solve(sim,fluid,rock,p,*args):
            if p['id']=='grid-0-1':raise BridgeError('EQUILIBRIUM_FAILED','error.simulationFailed','Injected failure')
            return original(sim,fluid,rock,p,*args)
        with patch.object(Simulation,'solve',solve):_,rows,meta=self.run_cfg(c)
        self.assertEqual(meta['failed_points'],1)
        self.assertEqual(rows[1]['summary']['diagram_status'],'failed')
        self.assertTrue(all(s['amount_mol'] is None for s in rows[1]['species']))
        self.assertEqual(rows[-1]['summary']['diagram_status'],'ok')
        bad=copy.deepcopy(rows[1]);bad['species'][0]['amount_mol']=0.
        with self.assertRaises(ValueError):validate_record(bad,1)
    def test_activity_fugacity_and_composition_axes_reach_requested_values(self):
        for variable, species in [('activity','CO2(aq)'),('fugacity','CO2(g)')]:
            c=diagram_config();c['diagram']['x']=dict(variable=variable,species=species,min=1e-5,max=1e-3,count=3,scale='log')
            _,rows,_=self.run_cfg(c)
            self.assertTrue(all(r['summary']['diagram_status']=='ok' for r in rows),[(r['summary']['diagram_status'],r['summary']['diagram_error']) for r in rows])
            for row in rows:
                target=next(v for v in row['constraints'] if v['kind']==variable)
                self.assertAlmostEqual(math.log10(target['actual']/row['summary']['diagram_x']),0,delta=1e-6)
        c=diagram_config();c['materials'].append(dict(id='salt',name='Salt',inputs=[dict(species='NaCl(aq)',amount=.02,unit='mol')]))
        c['diagram']['x']=dict(variable='composition',material_id='salt',min=0,max=3,count=3,scale='linear')
        _,rows,_=self.run_cfg(c)
        initial=next(v['amount'] for v in c['materials'][0]['inputs'] if v['species']=='NaCl(aq)')
        for row in rows:self.assertAlmostEqual(next(v['inlet_amount_mol'] for v in row['species'] if v['species']=='NaCl(aq)'),initial+.02*row['summary']['diagram_x'])

    def test_fixed_composition_overrides_retained_portions(self):
        c=diagram_config();c['diagram']['compositions']['initial']=0.
        c['diagram']['fixed'].append(dict(variable='composition',material_id='initial',value=2.))
        _,rows,_=self.run_cfg(c)
        self.assertTrue(all(r['summary']['diagram_status']=='ok' for r in rows))
        initial=next(v['amount'] for v in c['materials'][0]['inputs'] if v['species']=='CO2(aq)')
        for row in rows:self.assertAlmostEqual(next(v['inlet_amount_mol'] for v in row['species'] if v['species']=='CO2(aq)'),2*initial)
        c['diagram']['compositions']['initial']=1.
        c['diagram']['fixed'][-1]['value']=0.
        with self.assertRaises(BridgeError):Simulation(dict(config=c,records=self.handle['records'],source=self.source))

    def test_empty_effective_feed_is_rejected_before_creating_a_result_or_worker(self):
        for inputs in ([], [dict(species='H2O(aq)',amount=0.,unit='kg')]):
            for control in ('base', 'fixed', 'axis'):
                with self.subTest(inputs=inputs, control=control):
                    c=diagram_config();c['materials'].append(dict(id='empty',name='Empty',inputs=inputs))
                    c['diagram']['compositions']={'initial':0., 'empty':1.}
                    if control == 'fixed':
                        c['diagram']['compositions']['initial']=1.
                        c['diagram']['fixed'].append(dict(variable='composition',material_id='initial',value=0.))
                    elif control == 'axis':
                        c['diagram']['x']=dict(variable='composition',material_id='empty',min=0.,max=2.,count=3,scale='linear')
                    with tempfile.TemporaryDirectory() as tmp:
                        with patch('subprocess.Popen') as start, self.assertRaisesRegex(BridgeError, '没有实际投料'):
                            self.service.simulation_jobs.start(self.handle,c,tmp)
                        start.assert_not_called()
                        self.assertEqual(list(Path(tmp).iterdir()),[])
                    # The empty composition is harmless alongside a real input.
                    c['diagram']['compositions']['initial']=1.
                    if control == 'fixed':c['diagram']['fixed'][-1]['value']=1.
                    normalize_config(c,self.handle['records'],self.source)

    def test_excluded_water_cannot_supply_solvent_for_an_active_solute(self):
        c=diagram_config();c['materials'].append(dict(id='solute',name='Solute',inputs=[dict(species='CO2(aq)',amount=.01,unit='mol')]))
        c['diagram']['compositions']={'initial':0.,'solute':1.}
        with self.assertRaisesRegex(BridgeError, '当前投料不含水溶剂'):normalize_config(c,self.handle['records'],self.source)
        c['diagram']['fixed'].append(dict(variable='composition',material_id='initial',value=1.))
        _,rows,_=self.run_cfg(c)
        self.assertTrue(all(row['summary']['diagram_status']=='ok' for row in rows))

    def test_unused_amount_draft_is_ignored_only_until_its_effective_portions_are_positive(self):
        empty={'easyreaktoro_empty_number':True}
        for control in ('base', 'omitted', 'fixed'):
            with self.subTest(control=control):
                c=diagram_config();c['materials'].append(dict(id='draft',name='Draft',inputs=[dict(species='CO2(aq)',amount=copy.deepcopy(empty),unit='mol')]))
                if control != 'omitted':c['diagram']['compositions']['draft']=0.
                if control == 'fixed':
                    c['diagram']['compositions']['draft']=1.
                    c['diagram']['fixed'].append(dict(variable='composition',material_id='draft',value=0.))
                sim,rows,meta=self.run_cfg(c)
                self.assertTrue(all(row['summary']['diagram_status']=='ok' for row in rows))
                self.assertEqual(meta['config']['materials'][-1]['inputs'][0]['amount'],empty)
                self.assertEqual(sim.materials['draft']['CO2(aq)'],0.)
                for row in rows:
                    self.assertAlmostEqual(next(s['inlet_amount_mol'] for s in row['species'] if s['species']=='CO2(aq)'),.001)
                # Even with a zero first node, later positive nodes require the amount.
                c['diagram']['x']=dict(variable='composition',material_id='draft',min=0.,max=2.,count=3,scale='linear')
                with self.assertRaisesRegex(BridgeError, 'CO2.*未填写'):normalize_config(c,self.handle['records'],self.source)
                c['materials'][-1]['inputs'][0]['amount']=.002
                _,rows,_=self.run_cfg(c)
                for row in rows:
                    self.assertEqual(row['summary']['diagram_status'],'ok')
                    self.assertAlmostEqual(next(s['inlet_amount_mol'] for s in row['species'] if s['species']=='CO2(aq)'),.001+.002*row['summary']['diagram_x'])
    def test_calcite_assemblages_are_presence_not_amount_ranking(self):
        c=diagram_config();c['species']+=['Calcite','Ca+2'];c['materials'][0]['inputs'].append(dict(species='Calcite',amount=.001,unit='mol'))
        c['diagram']['view']='assemblage';c['diagram']['x'].update(min=3,max=9,count=3)
        _,rows,_=self.run_cfg(c)
        self.assertTrue(all(r['summary']['diagram_status']=='ok' for r in rows))
        self.assertEqual(json.loads(rows[0]['summary']['diagram_category']),[])
        self.assertIn('Calcite',json.loads(rows[2]['summary']['diagram_category']))
        for row in rows:
            mineral=next(v for v in row['species'] if v['species']=='Calcite')
            self.assertEqual('Calcite' in json.loads(row['summary']['diagram_category']),mineral['amount_mol']>1e-10)

    def test_mineral_only_grid_does_not_require_aqueous_properties(self):
        c=diagram_config();c['species']=['Quartz'];c['materials'][0]['inputs']=[dict(species='Quartz',amount=1.,unit='mol')]
        c['diagram']['view']='assemblage';c['diagram']['x']=dict(variable='pressure',min=1.,max=10.,count=2,scale='linear')
        _,rows,_=self.run_cfg(c)
        self.assertTrue(all(r['summary']['diagram_status']=='ok' for r in rows),[r['summary']['diagram_error'] for r in rows])
        self.assertTrue(all(json.loads(r['summary']['diagram_category'])==['Quartz'] for r in rows))

    def test_invalid_axes_reservoirs_and_limits_rejected(self):
        cases=[]
        for patcher in [lambda d:d.update(y=copy.deepcopy(d['x'])),lambda d:d['x'].update(count=0),lambda d:d['x'].update(min=float('nan')),lambda d:d['x'].update(scale='log',min=-1),lambda d:d.update(charge_balance_species='missing'),lambda d:d['fixed'].append(dict(variable='pressure',value=5)),lambda d:d.update(x=dict(variable='eh',min=0,max=1,count=3,scale='linear'),y=dict(variable='pe',min=0,max=1,count=3,scale='linear'))]:
            c=diagram_config();patcher(c['diagram']);cases.append(c)
        for c in cases:
            with self.subTest(diagram=c['diagram']),self.assertRaises(BridgeError):Simulation(dict(config=c,records=self.handle['records'],source=self.source))
    def test_inactive_numeric_drafts_survive_code_and_worker_but_never_constrain_the_grid(self):
        c=diagram_config();empty={'easyreaktoro_empty_number':True}
        c['materials'].append(dict(id='draft',name='Draft',inputs=[dict(species='CO2(aq)',amount=copy.deepcopy(empty),unit='mol')]))
        c['diagram']['compositions']['draft']=0.
        c['diagram']['fixed'][0]['value']=copy.deepcopy(empty)
        c['diagram']['axis_history']={'x':{'activity':dict(variable='activity',species='H+',min=copy.deepcopy(empty),max=.1,count=17,scale='log')}}
        parsed=parse_code(render_code(c),c);self.assertTrue(parsed['valid'],parsed)
        self.assertEqual(parsed['config']['diagram'],c['diagram'])
        _,rows,meta=self.run_cfg(c);self.assertTrue(all(row['summary']['diagram_status']=='ok' for row in rows))
        self.assertNotIn('axis_history',meta['diagram'])
        self.assertEqual(meta['diagram']['fixed'],[dict(variable='pressure',value=1.)])
        self.assertEqual(meta['config']['diagram'],c['diagram'])
        self.assertEqual(meta['diagram']['material_names']['initial'],c['materials'][0]['name'])
        with tempfile.TemporaryDirectory() as tmp:
            jobs=Jobs()
            try:
                status=jobs.start(self.handle,c,tmp);deadline=time.time()+30
                while status['status']=='running' and time.time()<deadline:time.sleep(.05);status=jobs.status(status['job_id'])
                self.assertEqual(status['status'],'completed',status)
                saved=json.loads((Path(status['output_path'])/'metadata.json').read_text())
                self.assertNotIn('axis_history',saved['diagram'])
                self.assertEqual(saved['config']['diagram'],c['diagram'])
                loaded=load_settings(Path(status['output_path'])/'simulation.ersim.json')
                replay,_,_=prepare_program(loaded['config'],loaded['code_editor'])
                self.assertIsNone(replay['materials'][-1]['inputs'][0]['amount'])
                _,replayed,_=self.run_cfg(replay)
                self.assertEqual([row['species'] for row in replayed],[row['species'] for row in rows])
            finally:jobs.close()
        c['diagram']['y']=dict(variable='eh',min=.1,max=.5,count=2,scale='linear')
        with self.assertRaises(BridgeError):Simulation(dict(config=c,records=self.handle['records'],source=self.source))

    def test_composition_axis_overrides_retained_base_draft_without_changing_it(self):
        c=diagram_config();c['diagram']['compositions']['initial']={'easyreaktoro_empty_number':True}
        c['diagram']['x']=dict(variable='composition',material_id='initial',min=.5,max=2.,count=3,scale='linear')
        _,rows,meta=self.run_cfg(c);self.assertTrue(all(row['summary']['diagram_status']=='ok' for row in rows))
        self.assertEqual(meta['diagram']['compositions'],{})
        self.assertEqual(meta['config']['diagram']['compositions'],c['diagram']['compositions'])
        c['diagram']['x']=dict(variable='ph',min=4.,max=12.,count=3,scale='linear')
        with self.assertRaises(BridgeError):Simulation(dict(config=c,records=self.handle['records'],source=self.source))

    def test_code_roundtrip_is_canonical_and_grid_survives_worker_save_reload(self):
        c=diagram_config();document=render_code(c);parsed=parse_code(document,c)
        self.assertTrue(parsed['valid'],parsed)
        self.assertEqual(parsed['config']['diagram'],c['diagram'])
        switched=copy.deepcopy(document)
        condition=next(x for x in switched['cells'] if x['id']=='conditions')
        condition['source']=condition['source'].replace("calculation_type = 'predominance'", "calculation_type = 'reaction'")
        back=parse_code(switched,c)
        self.assertTrue(back['valid'],back)
        self.assertEqual(back['config']['schedule'],c['schedule'])
        self.assertEqual(back['config']['calculation_type'],'reaction')
        cell=next(x for x in document['cells'] if x['id']=='conditions');cell['source']=cell['source'].replace("'max': 12.0","'max': 10.0")
        parsed=parse_code(document,c);self.assertEqual(parsed['config']['diagram']['x']['max'],10.)
        with tempfile.TemporaryDirectory() as tmp:
            jobs=Jobs()
            try:
                status=jobs.start(self.handle,c,tmp);deadline=time.time()+40
                while status['status']=='running' and time.time()<deadline:time.sleep(.05);status=jobs.status(status['job_id'])
                self.assertEqual(status['status'],'completed',status)
                self.assertEqual((status['completed'],status['total']),(6,6))
                root=Path(status['output_path']);saved=list(records(root));self.assertEqual(len(saved),6)
                metadata=json.loads((root/'metadata.json').read_text());self.assertEqual(metadata['diagram']['element'],'C')
                payload=explorer_payload(root);self.assertEqual(len(payload['summary']['rows']),6);self.assertIn('diagram',payload['metadata'])
                before={p.name:p.stat().st_mtime_ns for p in root.iterdir()}
                loaded=jobs.open_run(root);preview=jobs.explorer(loaded['job_id']);self.assertEqual(preview['point_count'],6)
                self.assertEqual(before,{p.name:p.stat().st_mtime_ns for p in root.iterdir()})
            finally:jobs.close()
