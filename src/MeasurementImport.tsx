import {useRef,useState} from 'react';
import {t} from './i18n';
import {simulationCall,simulationError} from './simulation-api';
import {base64} from './ChartExport';

export type ImportContext={
  mode?:'curve'|'conditions'|'position';axis?:'temperature_c'|'pressure_bar';fixed?:number;diagram?:boolean;
  recordId?:string;metric?:string;species?:string|null;element?:string|null;unit?:string;
};
type Preview={name:string;rows:string[][];header:boolean;columns:number[];locked:boolean};
const invalidFile=()=>new Error(t('请使用 UTF-8 CSV、TSV 或 XLSX 文件，最多 2000 行、128 列、4 MB。','Choose a UTF-8 CSV, TSV or XLSX with up to 2000 rows, 128 columns and 4 MB.'));
const isNumber=(s:string)=>/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)&&Number.isFinite(Number(s));
const norm=(s:string)=>s.toLowerCase().replace(/[\s\/_°()[\]-]+/g,'');

// Support quoted labels, doubled quotes and multiline notes in exported CSVs.
export function parseTable(text:string,tsv=false){
  const source=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  const first=source.split('\n').find(s=>s.trim())?.replace(/"(?:[^"]|"")*"/g,'')||'';
  const delimiter=tsv||first.includes('\t')?'\t':first.includes(';')?';':first.includes('，')&&!first.includes(',')?'，':',';
  const rows:string[][]=[];
  let row:string[]=[],value='',quoted=false,closed=false;
  const badQuotes=()=>new Error(t('文件中的引号格式无效。','Check the quotation marks in the file.'));
  for(let i=0;i<=source.length;i++){
    const char=source[i]??'\n';
    if(quoted){
      if(char!=='"')value+=char;
      else if(source[i+1]==='"'){value+='"';i++;}
      else{quoted=false;closed=true;}
    }else if(char===delimiter||char==='\n'){
      row.push(value.trim());value='';closed=false;
      if(row.length>128)throw invalidFile();
      if(char==='\n'){
        if(row.length>1||row[0])rows.push(row);
        if(rows.length>2000)throw invalidFile();
        row=[];
      }
    }else if(char==='"'&&!value.trim()&&!closed){quoted=true;value='';}
    else if(char==='"'||(closed&&char.trim()))throw badQuotes();
    else value+=char;
  }
  if(quoted)throw badQuotes();
  return rows;
}

function labels({mode='curve',axis,diagram}:ImportContext){
  const positions=diagram?[t('行','Row'),t('列','Column')]:[t('轮次','Round'),t('位置','Step')];
  const coordinates=mode==='position'?positions:mode==='conditions'?['T / °C','P / bar']:[axis==='pressure_bar'?'P / bar':'T / °C'];
  return [...coordinates,t('实测值','Observed')];
}

export function previewTable(rows:string[][],context:ImportContext,name:string,header?:boolean):Preview{
  if(!rows.length)throw invalidFile();
  if(rows[0].length<labels(context).length)
    throw new Error(t('文件缺少必需的数据列。请检查分隔符。','Missing required columns. Check the file delimiter.'));
  if(rows.some(row=>row.length!==rows[0].length))throw new Error(t('请检查各行的列数是否一致。','Use the same number of columns in each row.'));
  const first=rows[0].map(norm);
  const curve=first.includes('recordid')&&first.includes('property');
  const comparison=first.includes('matchby')&&first.includes('input1');
  const locked=curve||comparison;
  const hasHeader=locked||(header??(rows.length>1&&rows[0].every(v=>!isNumber(v))));
  const keys=hasHeader?first:[];
  const temp=['temperaturec','temperature','tc','t','温度','温度c'];
  const pressure=['pressurebar','pressure','pbar','p','压力','压力bar'];
  const pair=context.mode==='position'?[['roundorrow','round','pass','row','行','轮次'],['steporcolumn','step','column','位置','列']]:[temp,pressure];
  const groups=comparison?[['input1'],['input2']]:context.mode==='conditions'||context.mode==='position'?pair:
    [[...(context.axis==='pressure_bar'?pressure:temp),'x','横轴值']];
  groups.push(['observed','measured','measurement','value','实测值','实测',norm(context.metric||'')].filter(Boolean));
  if(locked&&(curve!==((context.mode??'curve')==='curve')||!keys.includes('observed')))
    throw new Error(t('请检查文件类型和实测数据的匹配方式。','Check the file type and how measurements are matched.'));
  const columns=groups.map(group=>group.map(key=>keys.indexOf(key)).find(i=>i>=0)??-1);
  if(locked){
    columns[columns.length-1]=keys.indexOf('observed');
    if(columns.includes(-1)||new Set(keys).size!==keys.length)throw invalidFile();
  }else{
    // Assign remaining columns in input order and show the choices before committing.
    for(let i=0;i<columns.length;i++)if(columns[i]===-1)columns[i]=first.findIndex((_,j)=>!columns.includes(j));
  }
  return {rows,name,header:hasHeader,columns,locked};
}

export function extractMeasurements({rows,header,columns,locked}:Preview,context:ImportContext){
  if(new Set(columns).size!==columns.length)throw new Error(t('每项数据请选择不同的列。','Choose a different column for each field.'));
  const keys=header?rows[0].map(norm):[];
  const curve=(context.mode??'curve')==='curve';
  const data:string[]=[];
  for(let i=header?1:0;i<rows.length;i++){
    const row=rows[i],read=(key:string)=>row[keys.indexOf(key)];
    if(locked&&curve&&read('observed')==='')continue; // Generated grid sample, not an observation.
    const check=(key:string,expected?:string|null)=>{
      const actual=read(key);
      if(expected==null||actual==null&&!locked)return;
      if(actual===expected||actual==="'"+expected&&/^[=+@-]/.test(expected))return;
      throw new Error(t('文件中的以下字段与当前选择不符 · ','File field differs from the current selection · ')+key);
    };
    check(curve&&(locked||keys.includes('property'))?'property':'metric',context.metric);
    check('unit',context.unit);
    check('species',context.species);
    check('element',context.element);
    if(curve)check('recordid',context.recordId);
    if(!curve){
      check('matchby',context.mode);
      if(context.mode==='position'){
        if(locked&&!keys.includes('coordinatekind'))throw new Error(t('原文件没有区分行列与轮次位置。请核对后粘贴三列实测值。','This file does not identify grid or path positions. Verify the coordinates and paste the three columns.'));
        check('coordinatekind',context.diagram?'diagram':'path');
      }
    }
    if(curve&&context.fixed!=null){
      const fixed=read(context.axis==='pressure_bar'?'temperaturec':'pressurebar');
      if((locked||fixed!=null)&&(!isNumber(fixed)||Number(fixed)!==context.fixed))
        throw new Error(t('固定温压条件与文件中的数值不符。','The fixed temperature or pressure differs from the file.'));
    }
    const cells=columns.map(col=>row[col]);
    if(!cells.every(isNumber))throw new Error(t('请检查文件中的数据行 ','Check row ')+(i+1)+t('，所选列必须是有效数字。',' in the file. The selected cells must be numeric.'));
    data.push(cells.join('\t'));
    if(data.length>300)throw new Error(t('一次最多对照 300 个实测值。','Compare up to 300 measurements at a time.'));
  }
  if(!data.length)throw new Error(t('文件中没有实测数据。','The file contains no measurements.'));
  return data.join('\n');
}

async function readTable(file:File){
  if(file.size>4*1024**2||!/\.(csv|tsv|xlsx)$/i.test(file.name))throw invalidFile();
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(/\.xlsx$/i.test(file.name)){
    const {rows}=await simulationCall<{rows:(string|number|null)[][]}>('read_measurement_sheet',{data:base64(bytes)});
    return rows.map(row=>row.map(value=>String(value??'').trim())).filter(row=>row.some(Boolean));
  }
  let text:string;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw invalidFile();}
  return parseTable(text,/\.tsv$/i.test(file.name));
}

export function MeasurementImport({context,replace,change}:{context:ImportContext;replace:boolean;change:(text:string)=>void}){
  const [table,setTable]=useState<Preview>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const load=async(file:File)=>{
    setBusy(true);setError('');setTable(undefined);
    try{setTable(previewTable(await readTable(file),context,file.name));}
    catch(e){setError(simulationError(e));}finally{setBusy(false);}
  };
  let text='',warning='';
  if(table)try{text=extractMeasurements(table,context);}catch(e){warning=simulationError(e);}
  return <>
    <div className="measurement-file">
      <small>{t('可粘贴无表头的数字，每行一组，以逗号或制表符分列。','Paste comma- or tab-separated numbers without headers, one measurement per line.')}</small>
      <input type="file" hidden ref={input} accept=".csv,.tsv,.xlsx" onChange={e=>{
        const file=e.target.files?.[0];e.target.value='';if(file)void load(file);
      }}/>
      <button type="button" disabled={busy} onClick={()=>input.current?.click()}
        title={t('导入 CSV、TSV 或 XLSX 首张工作表，最多 4 MB','Import CSV, TSV or the first sheet of an XLSX, up to 4 MB')}>
        {busy?t('正在读取…','Reading…'):t('导入 CSV / TSV / XLSX','Import CSV / TSV / XLSX')}</button>
    </div>
    {error&&<small className="research-warning" role="alert">{error}</small>}
    {table&&<div className="measurement-preview">
      <div className="measurement-preview-header">
        <strong>{table.name}</strong>
        <label><input type="checkbox" checked={table.header} disabled={table.locked}
          onChange={e=>setTable(previewTable(table.rows,context,table.name,e.target.checked))}/>{t('首行为表头','First row is a header')}</label>
      </div>
      <div className="measurement-columns">{labels(context).map((label,i)=><label key={i}>{label}
        <select value={table.columns[i]} disabled={table.locked} onChange={e=>setTable({...table,columns:table.columns.map((v,j)=>j===i?+e.target.value:v)})}>
          {table.rows[0].map((cell,j)=><option value={j} key={j}>{j+1}. {cell.slice(0,90)}</option>)}
        </select>
      </label>)}</div>
      {warning&&<small className="research-warning" role="alert">{warning}</small>}
      <div className="measurement-apply">
        {text&&<small>{t('实测值','Observed')} × {text.split('\n').length} · {text.split('\n')[0].replace(/\t/g,' · ')}</small>}
        <button type="button" onClick={()=>setTable(undefined)}>{t('取消','Cancel')}</button>
        <button type="button" disabled={!text} onClick={()=>{change(text);setTable(undefined);}}>
          {replace?t('替换实测数据','Replace measurements'):t('使用实测数据','Use measurements')}</button>
      </div>
    </div>}
  </>;
}
