import {t} from './i18n';

export type Quantity={metric:string;species?:string;element?:string};
export type ChartSelection=Quantity&{cycle?:number;chartId?:string};
export type Overlay=Quantity&{
  label?:string;
  points:{pass:number;step:number;observed:number;controlled?:boolean}[];
};
export type Metric=[title:string,unit:string,kind?:'species'|'element'];

// Measurement imports, plotted series and cross-run comparisons use the same keys and units.
export function resultMetrics():Record<string,Metric>{
  const dissolved=t('总溶解量','Total dissolved');
  return {
    pH:['pH','1'],Eh_V:['Eh','V'],ionic_strength_molal:[t('离子强度','Ionic strength'),'mol/kg H₂O'],
    water_activity:[t('水活度','Water activity'),'1'],water_mass_kg:[t('水质量','Water mass'),'kg'],
    temperature_c:[t('温度','Temperature'),'°C'],pressure_bar:[t('压力','Pressure'),'bar'],
    molality:['Molality','mol/kg H₂O','species'],activity:[t('活度','Activity'),'1','species'],
    activity_coefficient:[t('活度系数','Activity coefficient'),'1','species'],
    amount_mol:[t('物质的量','Amount'),'mol','species'],delta_amount_mol:[t('物质的量变化','Change in amount'),'mol','species'],
    molal:[dissolved,'mol/kg H₂O','element'],mmolal:[dissolved,'mmol/kg H₂O','element'],
    mg_kg_water:[dissolved,'mg/kg H₂O','element'],ppm_solution:[dissolved,'ppm (mg/kg solution)','element'],
    dissolved_mol:[dissolved,'mol','element'],solid_mol:[t('固相含量','In solids'),'mol','element'],
    gas_mol:[t('气相含量','In gas'),'mol','element'],total_mol:[t('各相总量','All phases'),'mol','element'],
    solid_delta_mol:[t('固相净变化','Net change in solids'),'mol','element']
  };
}

export function chartSelection(value:unknown):ChartSelection{
  const source=(value&&typeof value==='object'?value:{}) as Record<string,unknown>;
  const all=resultMetrics();
  const key=typeof source.metric==='string'&&Object.prototype.hasOwnProperty.call(all,source.metric)?source.metric:'';
  const field=all[key]?.[2];
  const name=field&&source[field];
  const q:ChartSelection={metric:key};
  if(field){
    if(typeof name==='string'&&name)q[field]=name;
    else q.metric='';
  }
  if(typeof source.chartId==='string')q.chartId=source.chartId;
  if(typeof source.pass==='number'&&Number.isSafeInteger(source.pass)&&source.pass>0)q.cycle=source.pass;
  return q;
}
