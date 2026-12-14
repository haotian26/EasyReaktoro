// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {inflateSync} from 'node:zlib';
import {setLanguage} from './i18n';
import {csvText,Plot,RowInput,type Series} from './ResearchChart';
import {wrapFigureText,exportFigure,figureBytes,imagePDF} from './ChartExport';
import {extractMeasurements,parseTable,previewTable,type ImportContext} from './MeasurementImport';

const {invoke,save}=vi.hoisted(()=>({invoke:vi.fn(),save:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke}));
vi.mock('@tauri-apps/plugin-dialog',()=>({save}));
afterEach(()=>{cleanup();setLanguage('zh-CN');vi.resetAllMocks();vi.unstubAllGlobals();vi.restoreAllMocks();});
const line=(name:string,xs:number[]):Series=>({id:name,name,reaction:'',points:xs.map(x=>({x,value:x,temperature_c:20,pressure_bar:1}))});
const figure=(xs:number[])=>({lines:[line('Na+ (aq)',xs)],pairs:[],xTitle:'Step',yTitle:'Na · mol/kg H₂O'});

it('keeps a single step readable and synchronizes irregular profiles without assuming pressure units',()=>{
  const onCursor=vi.fn();
  const {container,rerender}=render(<Plot {...figure([7])}/>);
  expect(container.querySelector('.research-cursor b')?.textContent).toEqual('Step 7');
  expect(container.querySelectorAll('svg text[text-anchor=middle]')).toHaveLength(2);
  expect(screen.getByRole('slider').hasAttribute('disabled')).toBe(true);
  rerender(<Plot {...figure([1,2,8])} selectedX={7} onCursor={onCursor}/>);
  expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('2');
  fireEvent.change(screen.getByRole('slider'),{target:{value:'1'}});
  expect(onCursor).toHaveBeenCalledWith(2,1);
});

it('saves a standalone SVG with visible legends, units, escaped context and no interactive highlights',async()=>{
  save.mockResolvedValue('/chosen.svg');invoke.mockResolvedValue({success:true});
  render(<Plot {...figure([1,2])} lines={[line('Na+ (aq)',[1,2]),line('hidden',[1,2])]}
    filename="test" subtitle={'P = 20 bar · <测试> & Na'} pairs={[{x:1,observed:.4}]}/>);
  fireEvent.click(screen.getByRole('button',{name:/hidden/}));
  fireEvent.click(screen.getByRole('button',{name:'SVG'}));
  await waitFor(()=>expect(invoke).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].defaultPath).toBe('test.svg');
  const {payload}=invoke.mock.calls[0][1];
  expect(payload).toMatchObject({path:'/chosen.svg',action:'save_artifact'});
  const output=Buffer.from(payload.data,'base64').toString();
  expect(output).not.toMatch(/data-cursor|data-radius|var\(--|hidden|NaN/);
  const doc=new DOMParser().parseFromString(output,'image/svg+xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  for(const text of ['Step','Na · mol/kg H₂O','Na+ (aq)','实测','P = 20 bar · <测试> & Na'])
    expect(doc.documentElement.textContent).toContain(text);
  expect(doc.querySelector('rect')?.getAttribute('fill')).toBe('#ffffff');
  expect(doc.querySelector('circle')?.getAttribute('r')).toBe('2.2');
  expect(screen.getByRole('img').querySelector('[data-cursor]')).toBeTruthy();
});

it('distinguishes constrained points in the plot and image and honours save cancellation',async()=>{
  setLanguage('en');save.mockResolvedValue(null);
  render(<Plot scatter xTitle="Observed pH" yTitle="Calculated pH" pairs={[
    {observed:6,predicted:6,controlled:true},{observed:7,predicted:7.2}
  ]}/>);
  const image=screen.getByRole('img') as unknown as SVGSVGElement;
  expect(image.querySelector('circle')?.getAttribute('fill')).toBe('none');
  expect(exportFigure(image,[]).svg).toContain('Controlled or conserved');
  expect(screen.getByTitle(/300 dpi raster/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'PDF'}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'PDF'}).hasAttribute('disabled')).toBe(false));
  expect(invoke).not.toHaveBeenCalled();
});

it('writes a lossless single-page PDF with byte-correct xref offsets and RGB pixels',async()=>{
  const data=new Uint8ClampedArray([1,2,3,255,4,5,6,255]);
  const bytes=Buffer.from(await imagePDF({width:2,height:1,data} as ImageData));
  const raw=bytes.toString('latin1');
  expect(raw.startsWith('%PDF-1.4')).toBe(true);
  const start=Number(raw.match(/startxref\n(\d+)/)?.[1]);
  expect(raw.slice(start)).toMatch(/^xref\n0 6/);
  raw.slice(start).split('\n').slice(3,8).forEach((entry,i)=>{
    expect(raw.slice(parseInt(entry),parseInt(entry)+7)).toBe((i+1)+' 0 obj');
  });
  const stream=bytes.subarray(raw.indexOf('stream\n',raw.indexOf('/Subtype /Image'))+7,raw.lastIndexOf('\nendstream'));
  expect([...(raw.includes('/FlateDecode')?inflateSync(stream):stream)]).toEqual([1,2,3,4,5,6]);
});

it('renders at 3000 pixels wide and releases the canvas and image URL',async()=>{
  const revokeObjectURL=vi.fn(),drawImage=vi.fn(),getContext=vi.spyOn(HTMLCanvasElement.prototype,'getContext');
  vi.stubGlobal('URL',{createObjectURL:()=>'/plot',revokeObjectURL});
  vi.stubGlobal('Image',class{onload=()=>{};set src(url:string){this.onload();}});
  getContext.mockReturnValue({drawImage} as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype,'toBlob').mockImplementation(callback=>callback({
    arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer
  } as Blob));
  expect([...await figureBytes({svg:'<svg/>',width:600,height:400},'png')]).toEqual([1,2,3]);
  expect(drawImage).toHaveBeenCalledWith(expect.anything(),0,0,3000,2000);
  expect(revokeObjectURL).toHaveBeenCalledWith('/plot');
  expect((getContext.mock.instances[0] as unknown as HTMLCanvasElement).width).toBe(0);
});

const imported=(text:string,context:ImportContext={})=>extractMeasurements(previewTable(parseTable(text),context,'values.csv'),context);
it('parses UTF-8 CSV, TSV, quoted labels, reordered columns and strict finite numbers',()=>{
  expect(imported('\uFEFF"Observed","Label","T / °C"\r\n-.4,"line 1,\n""2""",1e2')).toBe('1e2\t-.4');
  expect(imported('列\t实测值\t行\r\n2\t.338\t+1',{mode:'position'})).toBe('+1\t2\t.338');
  expect(imported('P / bar,T / °C,observed\n10,40,2',{mode:'conditions'})).toBe('40\t10\t2');
  expect(imported('1,2\n3,4')).toBe('1\t2\n3\t4');
  expect(imported('temperature_C,pressure_bar,observed\n90,1,92',{mode:'conditions',metric:'temperature_c'})).toBe('90\t1\t92');
  expect(()=>imported('temperature_C,pressure_bar,observed\n90,1,92',{mode:'curve',fixed:5})).toThrow();
  for(const invalid of ['25,"2','1,"3,4"','1,2\n,','1,2\n4,2,6','2,NaN','1,1e900','1,+1+1','1,2\n'.repeat(301)])
    expect(()=>imported(invalid)).toThrow();
});

it('reimports only measured property rows and validates fixed conditions and identity',()=>{
  const data=csvText([
    ['species','record_id','property','unit','temperature_C','pressure_bar','calculated','observed'],
    ['Ca','c','G0','J/mol',25,1,-4,null],['Fe','f','G0','J/mol',50,1,-2,-1.2]
  ]);
  const context:ImportContext={mode:'curve',metric:'G0',unit:'J/mol',fixed:1,species:'Fe'};
  expect(imported(data,context)).toBe('50\t-1.2');
  for(const mismatch of [{fixed:10},{metric:'H0'},{species:'Ca'},{unit:'kJ/mol'}])
    expect(()=>imported(data,{...context,...mismatch})).toThrow();
});

it('retains the original observation even for an unmatched result and checks element and match mode',()=>{
  const data=csvText([
    ['match_by','input_1','input_2','round_or_row','step_or_column','observed','calculated','metric','unit','element'],
    ['conditions',300,20,null,null,60,null,'mg_kg_water','mg/kg H₂O','La']
  ]);
  const context:ImportContext={mode:'conditions',metric:'mg_kg_water',unit:'mg/kg H₂O',element:'La'};
  expect(imported(data,context)).toBe('300\t20\t60');
  expect(()=>imported(data,{...context,element:'Ce'})).toThrow();
  expect(()=>imported(data,{...context,mode:'position'})).toThrow();
});

it('previews column choices without replacing existing input and accepts reselection of the same file',async()=>{
  setLanguage('en');
  const change=vi.fn();
  const {container}=render(<RowInput label="T, G" hint="T, G" text="25,1" change={change}/>);
  const file={name:'test.csv',size:18,arrayBuffer:async()=>new TextEncoder().encode('T,G,alt\n25,50,51').buffer};
  const load=()=>fireEvent.change(container.querySelector('input[type=file]')!,{target:{files:[file]}});
  load();
  fireEvent.change((await screen.findAllByRole('combobox'))[1],{target:{value:'2'}});
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Replace measurements'}));
  expect(change).toHaveBeenCalledWith('25\t51');
  load();fireEvent.click(await screen.findByRole('button',{name:'Cancel'}));
  expect(change).toHaveBeenCalledTimes(1);
});

it('sends XLSX bytes to the sheet reader and discards previews across measurement contexts',async()=>{
  const props={label:'T, G',hint:'T, G',text:'',change:vi.fn()};
  const {container,rerender}=render(<RowInput {...props} contextKey="a"/>);
  invoke.mockResolvedValue({rows:[['T','Observed'],[12,0]]});
  const file={name:'test.xlsx',size:3,arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer};
  fireEvent.change(container.querySelector('input[type=file]')!,{target:{files:[file]}});
  await screen.findByText('test.xlsx');
  expect(invoke).toHaveBeenCalledWith('simulation_call',{payload:{action:'read_measurement_sheet',data:'AQID'}});
  rerender(<RowInput {...props} contextKey="b"/>);
  expect(screen.queryByText('test.xlsx')).toBeNull();
  expect(props.change).not.toHaveBeenCalled();
});

it('does not amplify roundoff into a trend and keeps distinct ticks',()=>{
 const s=line('Na',[1,2,3]);s.points.forEach((p,i)=>p.value=i?2285.6190780172788:2285.6190780172783);
 const {container}=render(<Plot {...figure([1,2,3])} lines={[s]}/>);
 const ys=Array.from(container.querySelectorAll('.research-plot svg circle'),p=>Number(p.getAttribute('cy')));
 expect(ys.length).toBe(3);
 expect(Math.max(...ys)-Math.min(...ys)).toBeLessThan(.01);
 expect(new Set(Array.from(container.querySelectorAll('text[text-anchor="end"]'),p=>p.textContent)).size).toBe(5);
});
it('keeps diagram and path positions distinct, and checks exact IDs on property CSV',()=>{
 const header='match_by,input_1,input_2,observed,coordinate_kind\n';
 expect(()=>imported(header+'position,1,1,6,diagram',{mode:'position',diagram:false})).toThrow();
 expect(imported(header+'position,1,1,6,path',{mode:'position',diagram:false})).toBe('1\t1\t6');
 expect(()=>imported('record_id,property,temperature_C,observed\nA,G0,25,23',{mode:'curve',recordId:'B'})).toThrow();
});

it('keeps words and concentration units together and wraps long unbroken record names',()=>{
  for(const title of ['Calculated · Na · Total dissolved','计算 · Na · 总溶解量']){
    const lines=wrapFigureText(title+' / ppm (mg/kg solution)',334,13);
    expect(lines).toContain('ppm (mg/kg solution)');
    expect(lines).toContain(title);
  }
  const long='Nb(OH)2F6-3(aq)_'+ 'x'.repeat(200);
  expect(wrapFigureText(long,100,13).join('')).toEqual(long);
  expect(wrapFigureText('one two three',52,12)).toEqual(['one two','three']);
});
