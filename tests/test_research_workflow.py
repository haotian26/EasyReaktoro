"""Analysis contracts with artificial data, without a personal database."""
import base64
import copy
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
import zipfile

from bridge.easyreaktoro_runtime import analysis, impact, measurements, repository
from bridge.easyreaktoro_runtime.errors import BridgeError
from tests.test_analysis import sample
from tests.test_elements import synthetic


def workbook(cells):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as z:
        z.writestr("xl/workbook.xml", '<workbook xmlns:r="relationships"><sheets><sheet r:id="s"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="s" Type="test/worksheet" Target="worksheets/data.xml"/></Relationships>')
        z.writestr("xl/sharedStrings.xml", '<sst><si><t>Observed</t></si></sst>')
        z.writestr("xl/worksheets/data.xml", "<worksheet><sheetData><row>"+cells+"</row></sheetData></worksheet>")
    return base64.b64encode(output.getvalue()).decode()


class ResearchWorkflow(unittest.TestCase):
    def test_first_sheet_with_missing_cells_and_no_formulas(self):
        self.assertEqual(measurements.read_sheet(workbook('<c t="s" r="A1"><v>0</v></c><c r="C1"><v>1e-7</v></c>')),
                         {"rows":[["Observed",None,1e-7]]})
        for invalid in ("bad", workbook('<c r="A1"><f>1+1</f><v>3</v></c>'),
                        workbook('<c r="A1"><v>NaN</v></c>'), workbook('<c r="XY1"><v>3</v></c>')):
            with self.assertRaises(BridgeError):
                measurements.read_sheet(invalid)

    def test_axial_controls_differ_from_unconstrained_ph(self):
        data = [dict({"pass":1},step=i+1,run_index=i,temperature_c=25,pressure_bar=1,pH=6)
                for i in range(3)]
        data[2]["status"]="failed"
        points=SimpleNamespace(summary=data, record=lambda i:dict(summary=data[i],
            constraints=[dict(kind="ph",subject="HCl")] if i==0 else []))
        rows=[[1,1,1],[1,2,4],[1,3,6]]
        result=analysis.result_comparison(points,"pH",rows,by="position")
        self.assertEqual(result["statistics"],dict(matched=2,controlled=1,scored=1,unmatched=1,bias=2,rmse=2,mae=2))
        self.assertEqual(result["comparisons"][2]["error"],"failed")
        for key in ("temperature_c","pressure_bar"):
            self.assertNotIn("rmse",analysis.result_comparison(points,key,rows,by="position")["statistics"])
        for kind,subject,key,species in (("pe",None,"Eh_V",None),("ph","HCl","activity","H+"),
                                        ("activity","H+","pH",None),("activity","Na+","activity","Na+")):
            rec=dict(constraints=[dict(kind=kind,subject=subject)])
            self.assertEqual(analysis.control_reason(rec,{},key,species,None),kind)
            self.assertIsNone(analysis.control_reason(rec,{},"activity","K+",None))

    def test_elements_paging_conservation_and_ambiguous_positions(self):
        record,meta=synthetic()
        for sp in record["species"]:
            sp["run_index"]=0
        record["balances"]=[{"component":"Na"}]
        q=record["summary"]
        q.update({"pass":1,"step":1,"temperature_c":25,"pressure_bar":1,"run_index":0})
        pts=SimpleNamespace(summary=[q],record=lambda i:record)
        self.assertEqual(analysis.element_profile(pts,meta,"C")["points"][0]["dissolved_mol"],3)
        self.assertEqual(analysis.result_comparison(pts,"solid_delta_mol",[[25,1,0]],element="Na",
                                                  metadata=meta)["statistics"]["scored"],0)
        self.assertIsNone(analysis.control_reason(record,meta,"ppm_solution",None,"C"))
        for args in (dict(limit=0),dict(cycle=True),dict(offset=1)):
            with self.assertRaises(BridgeError):
                analysis.element_profile(pts,meta,"C",**args)
        pts.summary.append(q)
        with self.assertRaises(BridgeError):
            analysis.element_profile(pts,meta,"C")

    def test_reaction_conventions(self):
        one=sample("A",reaction={"reactants":{"water":1}})
        other=copy.deepcopy(one)
        lines=[dict(reaction="water → A")]*2
        check=lambda:analysis.reaction_comparison([one,other],lines)
        self.assertEqual(check(),"aligned")
        other["model"]["reference_evaluators"]={"water":"water-hgk-reference-v1"}
        self.assertEqual(check(),"reference")
        other["reaction"]["reactants"]["water"]=-1
        self.assertEqual(check(),"reaction")
        other["state"]="Gas"
        self.assertEqual(check(),"product")
        self.assertEqual(analysis.reaction_comparison([one],[dict(reaction="")]),"invalid")

    def test_usage_does_not_confuse_sources_or_execute_settings(self):
        a=sample("A")
        b=sample("B",dependencies=["A"],reaction={"reactants":{"A":1}})
        handle=dict(kind="rtdb",records=[a,b],meta={"id":"local"},path="db")
        with TemporaryDirectory() as directory:
            paths=[]
            def store(source, species):
                path=Path(directory)/("f"+str(len(paths))+".json")
                path.write_text(json.dumps(dict(database=source,version=1,config=dict(name="test",species=species),
                                                code_editor={"source":"raise Exception()"})))
                paths.append(str(path))
            old=dict(kind="rtdb",id="local",calculations={"A":repository.calculation_signature(a)})
            store(old,["B"])
            store({**old,"calculations":{"A":"old"}},["A"])
            store({**old,"id":"other"},["A"])
            store(old,"A")
            store({"kind":"rtdb","path":"db"},["B"])
            report=impact.usage(handle,"A",paths)
            self.assertEqual([m["comparison"] for m in report["matches"]],["same","changed","unknown"])
            self.assertEqual(report["matches"][0]["via"],["B"])
            self.assertEqual(report["unreadable"],[paths[3]])
            self.assertEqual(report["skipped"],1)
