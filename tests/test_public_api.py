"""Compare the packaged-facing Python API to desktop calculations, including negative cases."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from bridge.easyreaktoro_runtime.api import Database, Simulation, Results
from bridge.easyreaktoro_runtime.service import reaktoro
from bridge.easyreaktoro_runtime.distribution import differences
from bridge.easyreaktoro_runtime.simulation import Simulation as Solver
from bridge.easyreaktoro_runtime import repository
from tests.test_simulation_diagram import diagram_config
from tests.test_simulation_schedule import scheduled, override, setting, fixed
from tests.test_simulation_constraints import ph
from tests.test_simulation_process import route
from tests.test_simulation import config


class SourceTests(unittest.TestCase):
    def test_long_name_and_dangling_symlink_reserve_space_for_the_number(self):
        from bridge.easyreaktoro_runtime.simulation_jobs import result_destination
        with tempfile.TemporaryDirectory() as tmp:
            parent = Path(tmp)
            name = "条" * 80
            (parent / name).mkdir()
            first = result_destination(tmp, name)["suggested_name"]
            self.assertTrue(first.endswith(" 2"))
            self.assertLessEqual(len(first.encode()), 240)
            (parent / first).symlink_to(parent / "missing")
            self.assertTrue(result_destination(tmp, name)["suggested_name"].endswith(" 3"))

    def test_cannot_hide_changed_selection_with_equal_file_hash(self):
        saved = {"records_sha256":"same", "calculations":{"A":"one"}}
        self.assertTrue(differences(saved, {"records_sha256":"same"})["unverified"])
        self.assertEqual(differences(saved, {"calculations":{"A":"one","B":"two"}})["changed"], ["B"])

    def test_export_reviews_indirect_dependencies_and_privacy(self):
        from bridge.easyreaktoro_runtime.errors import BridgeError
        with tempfile.TemporaryDirectory() as tmp:
            def row(name, deps=()):
                return {"name":name, "composition":{"H":2,"O":1}, "state":"Aqueous",
                        "model":{"type":"constant","value":1}, "dependencies":deps}
            path=Path(tmp)/"source.rtdb"
            repository.create(str(path),"test",records=[
                row("A",["B"]),row("B",["C"]),dict(row("C"),references=[{"raw":"file:///tmp/file"}]),
                dict(row("D"),disabled=True)])
            db=Database(path)
            preview=db.share(["A"])
            self.assertEqual(preview["dependencies"],["B","C"])
            self.assertEqual(preview["local_paths"],["C"])
            self.assertEqual(db.share()["exclude_count"],1)
            for names in ([],["D"],["A","missing"]):
                with self.assertRaises(BridgeError):
                    db.share(names)
            dest=Path(tmp)/"copy.rtdb"
            with self.assertRaisesRegex(BridgeError, "local paths"):
                db.share(["A"],path=dest,token=preview["token"])
            self.assertFalse(dest.exists())

    def test_missing_override_does_not_fall_back_to_a_personal_database(self):
        with patch.dict(os.environ, EASYREAKTORO_DATABASE="/missing/unit/test.rtdb"):
            with self.assertRaises(FileNotFoundError):
                Database.default()

    def test_transitive_dependency_change_but_not_citation_or_unrelated_edit(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"source.rtdb"
            def row(name, deps=()):
                return {"name":name, "composition":{"H":2,"O":1}, "state":"Aqueous",
                        "model":{"type":"constant","value":1}, "dependencies":deps}
            repository.create(str(path),"test",records=[row('A',['B']),row('B',['C']),row('C'),row('D')])
            db=Database(path)
            self.assertEqual(db.inspect('C')['used_by'],{'direct':['B'],'indirect':['A']})
            sim=Simulation({'species':['A']},db)
            source=sim._source(sim.config)
            self.assertNotIn('path',source)
            self.assertEqual(set(source['calculations']),{'A','B','C'})
            self.assertTrue(differences(source,{**source,'id':'new'})['source'])
            db._handle['records'][0]['references']=[{'raw':'study'}]
            next(r for r in db._handle['records'] if r['name']=='D')['model']['value']=2
            self.assertFalse(differences(source,sim._source(sim.config)))
            next(r for r in db._handle['records'] if r['name']=='C')['model']['value']=2
            self.assertEqual(differences(source,sim._source(sim.config)),{'changed':['C']})
            path.rename(path.with_suffix('.moved'))
            with self.assertRaises(RuntimeError):
                _=db.source
            from bridge.easyreaktoro_runtime.errors import BridgeError
            from bridge.easyreaktoro_runtime.portable import share
            with self.assertRaisesRegex(BridgeError, "Reopen"):
                share(db._handle)
            with self.assertRaisesRegex(BridgeError, "Reopen"):
                db._service.simulation_jobs.start(db._handle,sim.config,tmp)


@unittest.skipIf(reaktoro is None,"External Reaktoro required")
class InterfaceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db=Database.official("SUPCRT","supcrtbl")

    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)

    def test_copy_omits_private_fields_and_rechecks_review(self):
        from bridge.easyreaktoro_runtime.errors import BridgeError
        src=self.root/"original.rtdb"
        dest=self.root/"out.rtdb"
        self.db._service.compose_commit(dict(selections=[dict(handle_id=self.db._id,names=config()["species"])],path=str(src)))
        db=Database(src)
        original=src.read_bytes()
        water=next(r for r in db._handle["records"] if r["name"]=="H2O(aq)")
        water.update(notes="unpublished notes",tags=["review later"])
        water["provenance"]["internal"]="/Users/user/name"
        water["model"]["calibration"]={"secret":"calibration payload"}
        preview=db.share()
        self.assertIn("H2O(aq)",preview["sensitive"])
        self.assertEqual(preview["calibrations"],["H2O(aq)"])
        with self.assertRaisesRegex(BridgeError,"selection changed"):
            db.share(path=dest,token=preview["token"],include_calibration=True)
        self.assertFalse(dest.exists())
        db.share(path=dest,token=preview["token"])
        with self.assertRaisesRegex(BridgeError,"new filename"):
            db.share(path=dest,token=preview["token"])
        copied=Database(dest)
        self.assertNotEqual(copied.source["id"],db.source["id"])
        self.assertEqual(len(copied.search()),len(db.search()))
        for value in [b"unpublished notes", b"review later", b"/Users/user/name", b"calibration payload"]:
            self.assertNotIn(value, dest.read_bytes())
        self.assertEqual(src.read_bytes(),original)

    def test_independent_closed_and_fractional(self):
        for i,transfer in enumerate(("closed","independent",{"aqueous":0.6})):
            sim=Simulation.path(name=f"test{i}",species=config()['species'],inputs=[("H2O(aq)",1,"kg"),("NaCl(aq)",.1,"mol")],
                points=[(25,1),(50,2)],activity_model="ideal",transfer=transfer,database=self.db)
            path=sim.save(self.root/f"sample{i}.ersim.json")
            with self.assertRaises(FileExistsError):
                sim.save(path)
            sim=Simulation.load(path,self.db)
            run=sim.run(self.root)
            self.assertTrue(run.complete)
            self.assertEqual(run.metadata['execution']['mode'],'standard')
            self.assertEqual(len(list(run)),2)
            start, follow = sim.preview()
            self.assertTrue(all(r["source"] == "material" for r in start["routes"]))
            self.assertTrue(all(r["fraction"] == 1 for r in start["routes"]))
            self.assertEqual(follow["routes"][0]["source"], "material" if i == 1 else "output")
            self.assertEqual(follow["routes"][0]["fraction"], .6 if i == 2 else 1)
            if i != 1:
                self.assertEqual(follow["routes"][0]["position"], 1)
            self.assertEqual(len(list(Results(run.path/'run.json'))),2)
            replay=Simulation.load(run.path/'simulation.ersim.json',self.db)
            self.assertEqual(replay.validate()['total'],2)
            r1,r2=list(run)
            for entry in r2['species']:
                name=entry['species']
                initial=next(x for x in r1['species'] if x['species']==name)
                expected=initial['inlet_amount_mol'] if i==1 else initial['amount_mol']*(.6 if i==2 else 1.)
                self.assertAlmostEqual(entry['inlet_amount_mol'],expected,delta=1e-11)
            self.assertTrue(all(abs(b['error_mol']) < 1e-9 for b in r2['process_balance']))

    def test_grid_multiround_and_fixed_ph(self):
        cfg=scheduled(2,2)
        cfg['schedule']['overrides']=[override("r2",[setting("warmer","temperature",fixed(35))],rounds={"start":2})]
        cfg['routes']=[route("previous_point","aqueous")]
        constrained=scheduled()
        constrained['equilibrium_constraints']=[ph(4)]
        for i,c in enumerate([cfg,constrained,diagram_config()]):
            sim=Simulation(c,self.db)
            plan=sim.validate()
            expected=list(sim.preview())
            self.assertEqual(len(expected),plan['total'])
            run=sim.run(self.root,name=f"scenario{i}")
            direct=[]
            Solver(dict(config=plan['config'],records=self.db._handle['records'],source=self.db.source)).run(direct.append)
            self.assertEqual(len(direct),len(expected))
            for actual,ref,point in zip(run,direct,expected):
                for key in ("temperature_c", "pressure_bar"):
                    self.assertAlmostEqual(actual["summary"][key], point[key])
                if i == 1:
                    self.assertEqual(point["constraints"][0]["value"],4)
                self.assertAlmostEqual(actual['summary']['pH'],ref['summary']['pH'],delta=1e-8)
                self.assertLess(actual['summary']['max_component_balance_error_mol'],1e-9)
                self.assertEqual(len(actual['species']),len(ref['species']))
                for a,b in zip(actual['species'],ref['species']):
                    self.assertEqual(a['species'],b['species'])
                    self.assertAlmostEqual(a['amount_mol'],b['amount_mol'],delta=1e-9)
            if i==0:
                self.assertEqual([p['temperature_c'] for p in expected],[25,25,35,35])
            elif i==1:
                self.assertAlmostEqual(next(iter(run))['summary']['pH'],4,places=6)

    def test_files_cannot_supply_database_path_or_solver_code(self):
        sim=Simulation(config(),self.db)
        path=sim.save(self.root/'test.ersim.json')
        payload=json.loads(path.read_text())
        payload['database'].update(name="other",path="/untrusted.rtdb")
        path.write_text(json.dumps(payload))
        with self.assertRaisesRegex(ValueError,'rebind'):
            Simulation.load(path,self.db)
        self.assertEqual(Simulation.load(path,self.db,rebind=True).validate()["total"],1)
        from bridge.easyreaktoro_runtime.simulation_program import prepare_program
        cfg,doc,_=prepare_program(config())
        flag=self.root/'executed'
        doc['cells'][-1]['source']=f"open({str(flag)!r},'w').close()"
        payload['code_editor']=dict(version=1,mode='code',dirty=False,document=doc,config=cfg)
        path.write_text(json.dumps(payload))
        with self.assertRaisesRegex(ValueError,'solver code'):
            Simulation.load(path,self.db,rebind=True)
        self.assertFalse(flag.exists())
