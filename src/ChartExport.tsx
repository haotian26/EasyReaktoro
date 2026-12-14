import {useState,type RefObject} from 'react';
import {save} from '@tauri-apps/plugin-dialog';
import {t} from './i18n';
import {simulationCall,simulationError} from './simulation-api';
import './chart-export.css';

export type LegendItem={label:string;color?:string;symbol:'line'|'dashed'|'observed'|'controlled'};
type Format='png'|'svg'|'pdf';
type Figure={svg:string;width:number;height:number};
type Props={chart:RefObject<SVGSVGElement>;legend:LegendItem[];subtitle?:string;filename?:string};
const palette:Record<string,string>={
  'var(--surface)':'#ffffff','var(--text)':'#192637','var(--muted)':'#5e6d7c','var(--line)':'#d9e0e8'
};

// Use conservative advances so CJK labels and long species names fit on a printed page.
export function wrapFigureText(text:string,width:number,size:number){
  const lines:string[]=[];
  const advance=(char:string)=>size*(/[^\x00-\x7f]|[MW@]/.test(char)?1.08:char===' ' ? .34 : .65);
  const measure=(s:string)=>Array.from(s).reduce((n,c)=>n+advance(c),0);
  for(const paragraph of text.split('\n')){
    let line='',used=0;
    const sep=paragraph.lastIndexOf(' / ');
    if(sep>0&&measure(paragraph)>width*.9&&measure(paragraph.slice(0,sep))<=width&&measure(paragraph.slice(sep+3))<=width){
      lines.push(paragraph.slice(0,sep),paragraph.slice(sep+3));
      continue;
    }
    for(const word of paragraph.trim().split(/\s+/)){
      const gap=line?advance(' '):0;
      if(line&&used+gap+measure(word)>width){lines.push(line);line='';used=0;}
      if(line){line+=' ';used+=gap;}
      for(const char of word){
        const n=advance(char);
        if(line&&used+n>width){lines.push(line);line='';used=0;}
        line+=char;used+=n;
      }
    }
    if(line)lines.push(line);
  }
  return lines;
}

/** Freeze visible series and axis labels, independently of the window theme and cursor. */
export function exportFigure(svg:SVGSVGElement,legend:LegendItem[],subtitle=''):Figure{
  const [, ,width,plotHeight]=svg.getAttribute('viewBox')!.split(/\s+/).map(Number);
  const root=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const append=(tag:string,attributes:Record<string,string|number>,text?:string)=>{
    const element=document.createElementNS(root.namespaceURI,tag);
    Object.entries(attributes).forEach(([name,value])=>element.setAttribute(name,String(value)));
    if(text!==undefined)element.textContent=text;
    root.append(element);
    return element;
  };
  const ink=palette['var(--text)'],muted=palette['var(--muted)'];
  root.setAttribute('font-family','Arial, Helvetica, sans-serif');
  root.setAttribute('font-size','12');
  root.setAttribute('fill',ink);
  append('title',{},[svg.getAttribute('aria-label'),subtitle].filter(Boolean).join(' · '));
  append('rect',{width:'100%',height:'100%',fill:'#ffffff'});
  let top=12;
  for(const line of wrapFigureText(subtitle,width-48,14)){
    append('text',{x:24,y:top+13,'font-size':14,'font-weight':600},line);
    top+=20;
  }
  if(subtitle)top+=8;
  const group=append('g',{transform:'translate(0 '+top+')'});
  for(const child of Array.from(svg.children))group.append(child.cloneNode(true));
  group.querySelectorAll('[data-cursor]').forEach(node=>node.remove());
  group.querySelectorAll('[data-radius]').forEach(node=>{
    node.setAttribute('r',node.getAttribute('data-radius')!);
    node.setAttribute('fill',node.parentElement!.getAttribute('stroke')!);
    node.removeAttribute('data-radius');
  });
  group.querySelectorAll('[fill],[stroke]').forEach(node=>{
    for(const attr of ['fill','stroke']){
      const value=node.getAttribute(attr);
      if(value&&palette[value])node.setAttribute(attr,palette[value]);
    }
  });
  top+=plotHeight+14;
  for(const item of legend){
    const y=top+8;
    if(item.symbol==='observed')append('path',{d:'M34 '+(y-5)+' l5 5 -5 5 -5 -5 Z',fill:ink});
    else if(item.symbol==='controlled')append('circle',{cx:34,cy:y,r:5,stroke:item.color!,fill:'none','stroke-width':2});
    else append('line',{x1:24,x2:44,y1:y,y2:y,stroke:item.color||muted,'stroke-width':2.3,'stroke-dasharray':item.symbol==='dashed'?'5 4':'none'});
    for(const line of wrapFigureText(item.label,width-78,12)){
      append('text',{x:54,y:top+12},line);
      top+=17;
    }
    top+=4;
  }
  const height=top+10;
  root.setAttribute('viewBox','0 0 '+width+' '+height);
  root.setAttribute('width',String(width));
  root.setAttribute('height',String(height));
  return {svg:new XMLSerializer().serializeToString(root),width,height};
}

const encode=(text:string)=>new TextEncoder().encode(text);

/** One image per page at 300 dpi. The uncompressed fallback also works on older WebKit. */
export async function imagePDF({width,height,data}:ImageData){
  const rgb=new Uint8Array(width*height*3);
  for(let i=0,j=0;i<data.length;i+=4){rgb[j++]=data[i];rgb[j++]=data[i+1];rgb[j++]=data[i+2];}
  const compress=typeof CompressionStream!=='undefined';
  const image=compress
    ?new Uint8Array(await new Response(new Response(rgb).body!.pipeThrough(new CompressionStream('deflate'))).arrayBuffer())
    :rgb;
  const w=(width*72/300).toFixed(2),h=(height*72/300).toFixed(2);
  const draw='q '+w+' 0 0 '+h+' 0 0 cm /Plot Do Q';
  const chunks:Uint8Array[]=[],offsets:number[]=[];
  let length=0;
  const add=(chunk:Uint8Array|string)=>{
    const bytes=typeof chunk==='string'?encode(chunk):chunk;
    chunks.push(bytes);length+=bytes.length;
  };
  const object=(body:string)=>{
    offsets.push(length);add(offsets.length+' 0 obj\n'+body+'\nendobj\n');
  };
  add('%PDF-1.4\n%âãÏÓ\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+w+' '+h+'] /Resources << /XObject << /Plot 5 0 R >> >> /Contents 4 0 R >>');
  object('<< /Length '+draw.length+' >>\nstream\n'+draw+'\nendstream');
  offsets.push(length);
  add('5 0 obj\n<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+
    ' /ColorSpace /DeviceRGB /BitsPerComponent 8 '+(compress?'/Filter /FlateDecode ':'')+'/Length '+image.length+' >>\nstream\n');
  add(image);add('\nendstream\nendobj\n');
  const xref=length;
  add('xref\n0 6\n0000000000 65535 f \n');
  for(const pos of offsets)add(String(pos).padStart(10,'0')+' 00000 n \n');
  add('trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n'+xref+'\n%%EOF\n');
  const bytes=new Uint8Array(length);
  let pos=0;
  for(const chunk of chunks){bytes.set(chunk,pos);pos+=chunk.length;}
  return bytes;
}

export async function figureBytes(figure:Figure,format:Format){
  if(format==='svg')return encode(figure.svg);
  const error=()=>new Error(t('无法生成图像，请尝试导出 SVG。','Unable to render this image. Try exporting SVG.'));
  const url=URL.createObjectURL(new Blob([figure.svg],{type:'image/svg+xml;charset=utf-8'}));
  const canvas=document.createElement('canvas');
  try{
    const image=new Image();
    await new Promise<void>((resolve,reject)=>{
      image.onload=()=>resolve();image.onerror=()=>reject(error());image.src=url;
    });
    const scale=Math.min(3000/figure.width,3900/figure.height);
    canvas.width=Math.round(figure.width*scale);canvas.height=Math.round(figure.height*scale);
    const ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx)throw error();
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    if(format==='pdf')return await imagePDF(ctx.getImageData(0,0,canvas.width,canvas.height));
    const png=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(error()),'image/png'));
    return new Uint8Array(await png.arrayBuffer());
  }finally{URL.revokeObjectURL(url);canvas.width=canvas.height=0;}
}

export function base64(bytes:Uint8Array){
  let data='';
  for(let i=0;i<bytes.length;i+=24576)data+=btoa(String.fromCharCode(...bytes.subarray(i,i+24576)));
  return data;
}

export function ChartExport({chart,legend,subtitle,filename='plot'}:Props){
  const [busy,setBusy]=useState(false),[note,setNote]=useState('');
  const run=async(format:Format)=>{
    if(!chart.current||busy)return;
    setBusy(true);setNote('');
    try{
      const figure=exportFigure(chart.current,legend,subtitle);
      const path=await save({defaultPath:filename+'.'+format,filters:[{name:format.toUpperCase(),extensions:[format]}]});
      if(!path)return;
      if(!path.toLowerCase().endsWith('.'+format))throw new Error(t('请使用所选图像格式的文件扩展名。','Use the selected image format as the file extension.'));
      const data=base64(await figureBytes(figure,format));
      const result=await simulationCall('save_artifact',{path,data});
      if(result.success!==true)throw new Error(t('文件未保存。','File not saved.'));
      setNote(t('已保存','Saved'));
    }catch(e){setNote(simulationError(e));}finally{setBusy(false);}
  };
  const labels={
    svg:t('SVG 矢量图','SVG vector graphic'),
    png:t('PNG 高清图像，宽度最高 3000 像素','High-resolution PNG up to 3000 pixels wide'),
    pdf:t('PDF 单页图像，300 dpi 栅格图','Single-page PDF with a 300 dpi raster image')
  };
  return <div className="chart-export">
    <small role="status">{busy?t('正在导出…','Exporting…'):note}</small>
    <span>{t('导出图像','Export figure')}</span>
    {(['svg','png','pdf'] as const).map(format=><button type="button" key={format} disabled={busy}
      title={labels[format]} onClick={()=>run(format)}>{format.toUpperCase()}</button>)}
  </div>;
}
