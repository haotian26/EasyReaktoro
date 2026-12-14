"""Bounded first-sheet XLSX import. Never evaluate formulas or open linked resources."""
import base64
import io
import math
import posixpath
import re
import zipfile
import xml.etree.ElementTree as ET

from .errors import BridgeError


def read_sheet(data):
    try:
        if not isinstance(data, str) or len(data) > 5592408:
            raise ValueError()
        contents = base64.b64decode(data, validate=True)
        if len(contents) > 4*1024**2:
            raise ValueError()
        with zipfile.ZipFile(io.BytesIO(contents)) as book:
            infos = book.infolist()
            if (len(infos) > 512 or len(set(book.namelist())) != len(infos)
                    or sum(i.file_size for i in infos) > 24*1024**2):
                raise ValueError()
            def xml(path):
                raw = book.read(path)
                if len(raw) > 8*1024**2 or b"\x00" in raw or b"<!DOCTYPE" in raw.upper():
                    raise ValueError()
                root = ET.fromstring(raw.decode("utf-8-sig"))
                for node in root.iter():
                    node.tag = node.tag.split("}")[-1]
                return root
            def plain(node):
                return "".join(t.text or "" for t in node.iter("t"))
            sheet = xml("xl/workbook.xml").find("sheets/sheet")
            rid = next(value for key,value in sheet.attrib.items() if key.endswith("}id"))
            rels = xml("xl/_rels/workbook.xml.rels")
            target, = [n.get("Target") for n in rels if n.get("Id") == rid
                       and n.get("TargetMode","Internal") == "Internal" and n.get("Type","").endswith("/worksheet")]
            path = posixpath.normpath(posixpath.join("/xl", target)).lstrip("/")
            if not path.startswith("xl/worksheets/") or not path.endswith(".xml"):
                raise ValueError()
            strings = ([plain(el) for el in xml("xl/sharedStrings.xml").findall("si")]
                       if "xl/sharedStrings.xml" in book.namelist() else [])
            rows = []
            width = 0
            for node in xml(path).iterfind("sheetData/row"):
                row = []
                for cell in node.findall("c"):
                    if cell.find("f") is not None:
                        raise BridgeError("MEASUREMENT_FORMULA", "error.simulationInput",
                                          "工作表含公式。请先复制并粘贴为值。")
                    value = cell.findtext("v")
                    kind = cell.get("t", "n")
                    if value is None and kind != "inlineStr":
                        continue
                    col = re.fullmatch(r"([A-Z]{1,2})[1-9]\d*", cell.get("r",""))[1]
                    index = 0
                    for char in col:
                        index = index*26+ord(char)-64
                    if not len(row) < index <= 128:
                        raise ValueError()
                    row.extend([None]*(index-len(row)-1))
                    if kind == "inlineStr":
                        value = plain(cell.find("is"))
                    elif kind == "s" and value.isdecimal():
                        value = strings[int(value)]
                    elif kind == "n":
                        value = float(value)
                        if not math.isfinite(value):
                            raise ValueError()
                    elif kind != "str":
                        raise ValueError()
                    if isinstance(value, str) and len(value) > 2048:
                        raise ValueError()
                    row.append(value)
                if row:
                    rows.append(row)
                    width = max(width, len(row))
                    if len(rows) > 2000:
                        raise ValueError()
            if not rows or sum(len(v) for row in rows for v in row if isinstance(v,str)) > 2000000:
                raise ValueError()
            return {"rows":[row+[None]*(width-len(row)) for row in rows]}
    except BridgeError:
        raise
    except Exception as exc:
        raise BridgeError("MEASUREMENT_SHEET", "error.simulationInput",
                          "无法读取首张工作表。请使用纯数值和文本，最多 2000 行、128 列、4 MB。") from exc
