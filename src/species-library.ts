import {useEffect, useMemo, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {t} from './i18n';
import {userMessage} from './user-messages';

export type SpeciesKey = {id:string; name:string; formula:string; charge:number; state:string; disabled?:boolean};
export type IndexEntry = SpeciesKey & {requires:boolean; used:boolean; unavailable?:string; dates?:{entered?:string; modified?:string}};
export type Issue = {species:string; message:string; code:string; severity:string};
type Index = {items:IndexEntry[]; issues:Issue[]|null};
type Scope = {handle_id:string; collection_id?:string; kind:string; path?:string; group?:string; embedded_name?:string; dirty:boolean};
type LinkFilter='all'|'requires'|'used'|'unused'|'similar'|'issues'|'draft'|'unavailable';
export type Filters = {state:string; model:string; elements:string[]; relation?:LinkFilter; dateField?:'entered'|'modified'; since?:string; until?:string};
export const cleanFilters=():Filters=>({state:'All',model:'All',elements:[]});
export type Group={id:string; name:string; ids:string[]};
type Preset={id:string; name:string; query:string; filters:Filters};
type Library={favorites:string[];groups:Group[];presets:Preset[]};
export const libraryKey=(scope:Scope)=>'easyreaktoro.species.v1.'+(scope.collection_id||JSON.stringify([scope.kind,scope.path,scope.group,scope.embedded_name]));
const emptyLibrary=():Library=>({favorites:[],groups:[],presets:[]});
export function readLibrary(key:string):Library{
  const raw=window.localStorage.getItem(key);
  if(raw===null)return emptyLibrary();
  const value=JSON.parse(raw);
  const ids=(xs:unknown)=>Array.isArray(xs)&&xs.every(s=>typeof s==='string');
  const named=(o:any)=>typeof o?.name==='string'&&!!o.name.trim()&&typeof o.id==='string'&&!!o.id;
  const valid=(f:any)=>ids(f?.elements)&&typeof f.state==='string'&&typeof f.model==='string'&&
    [undefined,'entered','modified'].includes(f.dateField)&&
    [undefined,'all','requires','used','unused','similar','draft','issues','unavailable'].includes(f.relation)&&
    [f.since,f.until].every(v=>v===undefined||typeof v==='string'&&(!v||/^\d{4}-\d{2}-\d{2}$/.test(v)));
  if(!ids(value?.favorites)||!Array.isArray(value?.groups)||!value.groups.every((g:any)=>named(g)&&ids(g.ids))||
     !Array.isArray(value?.presets)||!value.presets.every((p:any)=>named(p)&&typeof p.query==='string'&&
       valid(p.filters)))throw new Error('Invalid collection data');
  const keys=['favorites','selection',...value.groups.map((g:Group)=>g.id),...value.presets.map((g:Preset)=>g.id)];
  if(new Set(keys).size!==keys.length)throw new Error('Duplicate collection key');
  return value;
}
export function day(stamp?:string) {
  if(!stamp)return '';
  if(/^\d{4}-\d{2}-\d{2}$/.test(stamp))return stamp;
  const d=new Date(stamp);
  if(!Number.isFinite(d.getTime()))return '';
  return [d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
}
export const family=(row:{formula:string;charge:number;state?:string})=>
  JSON.stringify([row.formula.trim(),row.charge,row.state]);
export function families<T extends {formula:string;charge:number;state?:string}>(items:T[]){
  const groups=new Map<string,T[]>();
  for(const row of items){
    if(!row.formula?.trim())continue;
    const key=family(row), set=groups.get(key) || [];
    set.push(row);groups.set(key,set);
  }
  return groups;
}
export function matchingIds(filters:Filters,items:IndexEntry[],issues:Issue[],members?:string[]){
  const {since,until,dateField,relation}=filters;
  if(!members&&!since&&!until&&(!relation||relation==='all'))return undefined;
  const allowed=members&&new Set(members), flagged=new Set(issues.map(x=>x.species));
  const similar=relation==='similar'?families(items):null;
  return items.filter(row=>{
    if(allowed&&!allowed.has(row.id))return false;
    if(since||until){
      const stamp=day(row.dates?.[dateField||'entered']);
      if(!stamp||since&&stamp<since||until&&stamp>until)return false;
    }
    switch(relation){
      case 'requires':return row.requires;
      case 'used':return row.used;
      case 'unused':return !row.used;
      case 'draft':return row.disabled;
      case 'unavailable':return !!row.unavailable;
      case 'similar':return (similar?.get(family(row))?.length||0)>1;
      case 'issues':return flagged.has(row.name);
      default:return true;
    }
  }).map(row=>row.id);
}
const uid=()=>globalThis.crypto?.randomUUID?.()||Math.random().toString(36).slice(2);
export function useSpeciesLibrary(summary:Scope|null,filters:Filters,alert:(message:string)=>void) {
  const key=summary?libraryKey(summary):'';
  const [refresh,reload]=useState(0);
  const [snapshot,setSnapshot]=useState<{key:string;data:Library}>();
  const data=useMemo(()=>{
    if(!key)return emptyLibrary();
    if(snapshot?.key===key)return snapshot.data;
    try{return readLibrary(key);}catch{return null;}
  },[key,snapshot]);
  const library=data||emptyLibrary();
  const [active,setActive]=useState('');
  const [picked,setPicked]=useState<string[]>([]);
  const [response,setResponse]=useState<{scope:Scope;index?:Index;error?:string}>();
  const [trail,setTrail]=useState<{id:string;name:string}[]>([]);
  useEffect(()=>{setActive('');setPicked([]);setTrail([]);},[key,summary?.handle_id]);
  useEffect(()=>{
    if(!summary)return;
    let valid=true;
    invoke<Index>('species_index',{handleId:summary.handle_id}).then(index=>{
      if(!valid)return;
      if(!Array.isArray(index?.items))return;
      setResponse({scope:summary,index});
      const ids=new Set(index.items.map(x=>x.id));
      setPicked(old=>old.filter(id=>ids.has(id)));
      setTrail(old=>old.filter(x=>ids.has(x.id)));
    }).catch(e=>{if(valid)setResponse({scope:summary,error:userMessage(e)});});
    return ()=>{valid=false;};
  },[summary,refresh]);
  // Retain the last index during an in-place save. Never reuse it across handles.
  const current=summary && response?.scope.handle_id===summary.handle_id && libraryKey(response.scope)===key?response:undefined;
  const index=current?.index;
  const items=useMemo(()=>index?.items||[],[index]);
  const lookup=useMemo(()=>new Map(items.map(x=>[x.id,x])),[items]);
  const selected=picked.map(id=>lookup.get(id)).filter((x):x is IndexEntry=>!!x);
  const issues=useMemo(()=>index?.issues||[],[index]);
  const byFamily=useMemo(()=>families(items),[items]);
  const byName=useMemo(()=>{
    const names=new Map<string,IndexEntry|null>();
    for(const item of items)names.set(item.name,names.has(item.name)?null:item);
    return names;
  },[items]);
  const groups=[{id:'favorites',name:t('收藏','Favorites'),ids:library.favorites},...library.groups].map(group=>({
    ...group,ids:group.ids.filter(id=>lookup.has(id))
  }));
  useEffect(()=>{if(active==='selection'&&!picked.length)setActive('');},[active,picked.length]);
  const members=active==='selection'?picked:active?groups.find(x=>x.id===active)?.ids||[]:undefined;
  const included=useMemo(()=>matchingIds(filters,items,issues,members),[filters,items,issues,members]);
  const last=trail.at(-1);
  const target=last&&lookup.get(last.id);
  const go=(name:string)=>{
    const match=byName.get(name);
    if(!match){alert(t('未找到唯一的记录，无法跳转。','No unique record was found.'));return;}
    setTrail(old=>[...old,{id:match.id,name}]);
  };
  function update(next:Library){
    if(!key||!data||!index)return false;
    try{
      const disk=readLibrary(key);
      if(JSON.stringify(disk)!==JSON.stringify(data)){
        setSnapshot({key,data:disk});setActive('');
        alert(t('另一窗口已更新分组。已重新读取，请再操作一次。','Groups changed in another window. Reloaded the latest list. Please try again.'));
        return false;
      }
      window.localStorage.setItem(key,JSON.stringify(next));
      setSnapshot({key,data:next});return true;
    }
    catch{alert(t('本机空间不足或设置不可写，未保存分组或筛选。','Could not save collections or filters. Check local storage.'));return false;}
  }
  const editMembers=(id:string,ids:string[],add:boolean)=>{
    const affected=new Set(ids);
    const change=(before:string[])=>add?[...new Set([...before,...ids])]:before.filter(i=>!affected.has(i));
    return update(id==='favorites'?{...library,favorites:change(library.favorites)}:
      {...library,groups:library.groups.map(g=>g.id===id?{...g,ids:change(g.ids)}:g)});
  };
  function put(name:string,kind:'groups'|'presets',id:string,query:string){
    name=name.trim();
    if(!name)return t('请输入名称。','Enter a name.');
    if((kind==='groups'&&['收藏','favorites'].includes(name.toLowerCase()))||library[kind].some(g=>
      g.id!==id&&g.name.normalize().toLowerCase()===name.normalize().toLowerCase()))return t('该名称已使用。','That name is already in use.');
    const next={...library};
    // A rename preserves membership and saved criteria.
    if(kind==='groups')next.groups=id?library.groups.map(g=>g.id===id?{...g,name}:g):[...library.groups,{id:uid(),name,ids:picked}];
    else next.presets=id?library.presets.map(g=>g.id===id?{...g,name}:g):[...library.presets,{id:uid(),name,query,filters}];
    return update(next)?'':t('无法保存本机设置。','Could not save local settings.');
  }
  function remove(id:string){
    const saved=update({...library,groups:library.groups.filter(g=>g.id!==id),presets:library.presets.filter(g=>g.id!==id)});
    if(saved&&active===id)setActive('');
    return saved;
  }
  function choose(ids:string[],add:boolean){
    const set=new Set(ids);
    const next=add?[...new Set([...picked,...ids])]:picked.filter(i=>!set.has(i));
    setPicked(next);
    if(!next.length&&active==='selection')setActive('');
  }
  return {key,active,setActive,groups,selected,choose,picked:new Set(picked),members,editMembers,put,remove,
    presets:library.presets,issues,index,lookup,byFamily,byName,available:!!data,loading:!!summary&&current?.scope!==summary,
    error:current?.error,retry:()=>{setResponse(undefined);reload(n=>n+1);},
    included:target?[target.id]:included,go,target,clearTrail:()=>setTrail([]),back:()=>setTrail(list=>list.slice(0,-1))};
}
export type SpeciesLibrary=ReturnType<typeof useSpeciesLibrary>;
