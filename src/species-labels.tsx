import {t,useLanguage} from './i18n';
import {translateModelMessage} from './i18n-models';

export const stateLabel = (value:string) => ({Aqueous:t("水溶液", "Aqueous"),Gas:t("气相", "Gas"),Liquid:t("液相", "Liquid"),Solid:t("固相", "Solid"),CrystallineSolid:t("晶体固相", "Crystalline solid"),IonExchange:t("离子交换", "Ion exchange"),Adsorbed:t("吸附态", "Adsorbed"),Unknown:t("未指定", "Unspecified")}[value] || value || "—");
export const modelLabel=(value:string,short=false)=>({"extended-maier-kelley":short?'EMK':'Extended Maier–Kelley',"modified-ryzhenko-bryzgalin":short?'MRB':'Modified Ryzhenko–Bryzgalin',"akinfiev-diamond":short?'AD':'Akinfiev–Diamond',"reaktoro-native":t("Reaktoro 数据", "Reaktoro data"),"converted-standard-state":t("数据库热力学模型", "Database thermodynamic model"),"HollandPowell":'Holland–Powell',"WaterHKF":t("HKF（水）", "HKF (water)"),"PhreeqcLgK":'PHREEQC log K',"StandardThermoModel":t("数据库标准态", "Database standard state"),"VantHoff":'van’t Hoff',"ReactionStandardThermoModel":t("反应标准态模型", "Reaction standard-state model")}[value] || (value?.includes("Ryzhenko") && short ? "MRB" :
  value?.includes("Extended Maier") && short ? "EMK" :
  value?.includes("Akinfiev") && short ? "AD" : value ? translateModelMessage(value) : "") || t("未提供", "Not provided"));

export const thermoNames: Record<string, string> = {
  G0: "G°",
  H0: "H°",
  S0: "S°",
  Cp0: "Cₚ°",
  V0: "V°",
  VP0: "(∂V°/∂P)ₜ",
  VT0: "(∂V°/∂T)ₚ",
  logK: "log K",
  reaction_G0: "ΔᵣG°",
};

export function referenceText(reference: any) {
  if(typeof reference==="string")return reference;
  if (reference?.raw) return String(reference.raw);
  if (reference?.citation || reference?.text) return String(reference.citation || reference.text);
  return [
    reference?.authors,
    reference?.year,
    reference?.title,
    reference?.journal,
    reference?.volume,
    reference?.pages,
  ]
    .filter(Boolean)
    .join(". ") || String(reference?.doi || "");
}

export function sourceText(source:Record<string,any>={}) {
  if(typeof source.display_source==="string") return source.display_source;
  if(typeof source.source==="string") return source.source;
  if(source.source_species && Number.isFinite(source.water_count)) {
    return t(`由 ${source.source_species} 加 ${source.water_count} H₂O 换算。`, `Derived from ${source.source_species} by adding ${source.water_count} H₂O.`);
  }
  if(source.group && source.database) return [source.group,source.database].join(" / ");
  if(typeof source.database==="string" && !source.source_path && !/[/\\]|\.(rtdb|json|ya?ml|pdf)$/i.test(source.database)) return source.database;
  return typeof source.provider==="string" && !["EasyReaktoro","Imported YAML","Imported records JSON","Literature"].includes(source.provider) ? source.provider : "";
}

export function ReferenceList({ references=[] }: { references?: any[] }) {
  useLanguage();
  const entries = references.filter(x=>x?.kind!=="species-reference-token" && referenceText(x).trim() &&
    !/^reference not found[.!]?$/i.test(referenceText(x).trim()));
  if (!entries.length) return <p className="empty-note">{t("暂无参考文献", "No references")}</p>;
  return (
    <div className="reference-list">
      {entries.map((x,i)=>{
        const text=referenceText(x);
        const doi=String(x?.doi || "").trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i,"");
        return <article key={i}>{text}{doi && !text.toLowerCase().includes(doi.toLowerCase()) && <div>DOI {doi}</div>}
          {x?.original_text&&<details><summary>{t("查看原始编码文本","Show original encoded text")}</summary>{x.original_text}</details>}</article>;
      })}
    </div>
  );
}
