"""Offline acceptance on a clean user account. Run from a directory with both wheels."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import plistlib
import tempfile

here = Path(__file__).resolve().parent


def run(cwd, package, source, **values):
    env = dict(os.environ, HOME=str(cwd), PYTHONNOUSERSITE="1", PYTHONPATH=str(package), **values)
    env.pop("EASYREAKTORO_DATABASE", None)
    subprocess.run([sys.executable, "-B", "-c", source], cwd=cwd, env=env, check=True)


def main():
    with tempfile.TemporaryDirectory(prefix="RTDB acceptance ") as tmp:
        root = Path(tmp)
        reader, api = root / "reader", root / "api"
        for target, pattern in [(reader, "easyreaktoro_rtdb-*.whl"), (api, "easyreaktoro-*.whl")]:
            wheel, = here.glob(pattern)
            subprocess.run([sys.executable,"-B","-m","pip","install","--disable-pip-version-check",
                            "--no-cache-dir","--no-index","--no-deps","--no-compile","--target",str(target),str(wheel)], check=True)
        run(root, api, """
from easyreaktoro import Database, Simulation
import reaktoro
from pathlib import Path
print('Reaktoro', reaktoro.__version__)
try: Database.default()
except ValueError: pass
else: raise AssertionError("Unexpected personal database")
db=Database.official("SUPCRT","supcrtbl")
names=["H2O(aq)","H+","OH-","Na+","Cl-","NaCl(aq)"]
# Create an independent RTDB with the application's native composition service.
db._service.compose_commit(dict(selections=[dict(handle_id=db._id,names=names)],path="sample.rtdb"))
sim=Simulation.path(database=db, name="official", species=names,
    inputs=[("H2O(aq)",1,"kg"),("NaCl(aq)",.1,"mol")],
    points=[(25,1),(50,5)], transfer="closed", activity_model="ideal")
out=sim.run(".")
print("Official database without RTDB settings:",[row["summary"]["pH"] for row in out])
source = Database("sample.rtdb")
assert isinstance(source.references(), list)
assert isinstance(source.history("Na+"), list)
columns = source.compare(["Na+","Cl-"], temperature_c=25, pressure_bar=1)
assert [c["record"]["name"] for c in columns] == ["Na+", "Cl-"]
assert all("G0" in c["evaluation"]["properties"] for c in columns)
assert columns[0]["evaluation"] == source.evaluate("Na+",25,1)
sweep = source.curve(["Na+", "Cl-"], property="G0", axis="temperature_c",
    start=25, stop=50, fixed=1, count=3, observations=[(32,0)], target="Na+")
assert sweep["series"][0]["points"][0]["value"] == columns[0]["evaluation"]["properties"]["G0"]
assert sweep["comparisons"][0]["predicted"] == source.evaluate("Na+",32,1)["properties"]["G0"]
print("Independent API comparison and off-grid measurement OK")
review = source.share(names)
source.share(names, path="export.rtdb", token=review["token"])
assert source.differences("export.rtdb")["items"]
assert "fields" in source.differences("export.rtdb", name="Na+")
Path("sample.rtdb").unlink()
Path("export.rtdb").rename("Moved sample 数据.rtdb")
print("Portable export OK, original removed")
""")
        run(root, reader, """
from importlib.util import find_spec
import rtdb
assert find_spec("easyreaktoro") is None and find_spec("easyreaktoro_runtime") is None
db=rtdb.load_database("Moved sample 数据.rtdb")
water=db.species("H2O(aq)").standardThermoProps(298.15,1e5)
assert len(db.species())>=6 and -240000 < float(water.G0) < -235000
print("Independent reader:",len(db.species()),float(water.G0))
""")
        run(root, api, """
from easyreaktoro import Database, Results, Simulation
from pathlib import Path
db=Database('Moved sample 数据.rtdb')
sim=Simulation.load('official/simulation.ersim.json',db,rebind=True)
sim.config['name']='local'
sim=sim.with_project("Study", conditions="Closed system", limits="Two points")
sim.save('local.ersim.json')
found=Simulation.find_projects('.',name='Study')
assert len(found['settings'])==1 and not found['unreadable']
sim=Simulation.load(found['settings'][0]['path'],db)
assert not 'path' in sim.validate()['database']
a,b=Results('official'),sim.run('.')
assert a.complete and b.complete and len(list(b))==2
for old,new in zip(a,b):
    assert abs(old['summary']['pH']-new['summary']['pH'])<1e-7
    assert new['summary']['max_component_balance_error_mol']<1e-9
    assert len(old['species']) == len(new['species']) and old['species']
    for r,s in zip(old['species'],new['species']):
        assert r['species']==s['species'] and abs(r['amount_mol']-s['amount_mol'])<1e-9
info = b.information()
assert info['project']['conditions']=='Closed system' and info['successful']==2
assert 'Na+' in info['solutes'] and 'H2O(aq)' not in info['solutes']
comparison = b.compare_observations('pH', [(25,1,list(b)[0]['summary']['pH']), (40,5,1)])
assert comparison['statistics']['unmatched']==1 and comparison['statistics']['rmse']==0
assert 'Na' in info['elements']
profile=b.element_profile('Na')
assert all(abs(p['dissolved_mol']-.1)<1e-9 and p['mg_kg_water']>p['ppm_solution'] for p in profile['points'])
assert b.compare_observations('temperature_c',[(25,1,25)])['statistics']['scored']==0
assert b.compare_observations('molal',[(25,1,.1)],element='Na')['statistics']['matched']==1
assert abs(b.compare_runs(a,metric='molal',element='Na')['runs'][1]['points'][0]['delta'])<1e-9
usage=db.usage('Na+', ['local.ersim.json','local'])
assert len(usage['matches'])==2 and all(x['comparison']=='same' for x in usage['matches'])
print('RTDB replay, project, element profile, controls, comparison, usage and balance OK')
""")
        bridge = here / "EasyReaktoro.app/Contents/Resources/bridge"
        if bridge.is_dir():
            # Exercise the actual NDJSON boundary used by the desktop, including
            # settings imported from the independent Python implementation.
            bridge_script = bridge / "reaktoro_bridge.py"
            version = plistlib.loads((bridge.parents[1] / "Info.plist").read_bytes())["CFBundleShortVersionString"]
            env = dict(os.environ, HOME=str(root), PYTHONNOUSERSITE="1", PYTHONPATH="")
            env.pop("EASYREAKTORO_DATABASE", None)
            with subprocess.Popen([sys.executable, "-B", str(bridge_script), "--desktop-version", version],
                                  text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=root, env=env) as worker:
                def call(op="simulation.request", **args):
                    worker.stdin.write(json.dumps(dict(request_id=1, op=op, **args)) + "\n")
                    worker.stdin.flush()
                    response = json.loads(worker.stdout.readline())
                    assert response["ok"], response.get("error")
                    return response
                handle = call("rtdb.open", path="Moved sample 数据.rtdb")["summary"]["handle_id"]
                index = call("database.species_index", handle_id=handle)
                assert len(index["items"]) >= 6 and not index["issues"]
                ids = [row["id"] for row in index["items"] if row["name"] in ("Na+","Cl-")]
                page = call("database.species_page", handle_id=handle, include_ids=ids)
                assert page["total"] == 2 and {row["name"] for row in page["items"]} == {"Na+","Cl-"}
                assert call("database.species_page", handle_id=handle, include_ids=[])["total"] == 0
                for row in page["items"]:
                    details = call("species.details",handle_id=handle,species_id=row["id"])
                    assert details["name"] == row["name"] and "display_references" in details
                print("Desktop species index, details and selection OK")
                payload = call(handle_id=handle, action="load_settings", path="local.ersim.json")
                assert not payload.get("database_changes"), payload.get("database_changes")
                job = call(handle_id=handle, action="start", config=payload["config"], directory=str(root), result_name="app")
                for _ in range(300):
                    status = call(action="status", job_id=job["job_id"])
                    if status["status"] != "running":
                        break
                    time.sleep(.1)
                assert status["status"] == "completed", status
                assert status["source"]["versions"]["easyreaktoro"] == version
                opened = call(action="open_run", path=str(root / "local"))
                assert opened["completed"] == 2
                info = call(action="run_information", job_id=opened["job_id"])
                assert info["project"]["name"]=="Study" and info["successful"]==2
                check = call(action="compare_observations", job_id=opened["job_id"], by="position",
                             metric="molality", species="Na+", rows=[[1,2,.1]])
                assert check["comparisons"][0]["temperature_c"]==50 and check["statistics"]["matched"]==1
                profile = call(action="element_profile", job_id=opened["job_id"], element="Na")
                assert abs(profile["points"][0]["dissolved_mol"]-.1)<1e-9
                multi = call(action="compare_runs", paths=[str(root/"local"),str(root/"official")], metric="pH")
                assert abs(multi["runs"][1]["points"][1]["delta"])<1e-7
                curve = call(handle_id=handle, action="property_curve", names=["Na+"], property="G0",
                             axis="temperature_c", start=25, stop=50, fixed=1, count=3)
                assert len(curve["series"][0]["points"])==3 and curve["series"][0]["points"][0]["value"] is not None
                backup = str(root / 'versions')
                def maintain(action, **data):
                    return call('rtdb.maintain', handle_id=handle, backups_root=backup,
                                payload=dict(action=action, **data))
                preview = maintain('preview', kind='bulk', operation='tag', ids=ids, value='study')
                maintain('apply', token=preview['token'])
                call('rtdb.save', handle_id=handle, backups_root=backup)
                assert maintain('history', species_id=ids[0])['events']
                assert not call(handle_id=handle, action='load_settings', path='local.ersim.json').get('database_changes')
                print('Desktop RTDB batch tags and record history preserve model identity')
                worker.stdin.close()
                worker.wait(timeout=10)
            assert (root/"app/points.ndjson").read_bytes() == (root/"local/points.ndjson").read_bytes()
            print("Desktop bridge loaded Python settings and results. Point records match byte for byte.")
            message = json.dumps({"request_id":1,"op":"runtime.probe"})+"\n"
            cp = subprocess.run([sys.executable,"-B","-S",str(bridge_script)],input=message,
                text=True,capture_output=True,cwd=root,timeout=12,check=True)
            result = json.loads(cp.stdout)
            assert result.get("available") is False, result
            print("Missing runtime reported without blocking")


if __name__ == "__main__":
    main()
