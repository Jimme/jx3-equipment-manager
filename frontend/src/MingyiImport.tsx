import {Origin} from './GradeFields';
import { Fragment, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import type { Preview } from './BatchChanges';
import { equipmentInput, fieldsFor, invalidDetail, type Fields } from './batchFields';
import { ChoicesFields, draftChoices, serializeChoices, type ChoicesDraft } from './ChoicesFields';
import { decodeMingyi, eligible, groups, itemKey, matches, positions, type Detail, type Item } from './mingyi';
import { requestId } from './requestId';
import type { Character, Data, Run, Template } from './types';
import './mingyi.css';

type Match = Pick<Fields,'cycle_origin_id'|'catalog_constitution'|'name'|'green_stats_ok'|'has_constitution_socket'> & {
  detail?:Detail; origin:string; conflict?:string; grade?:number;
};
type Draft = {
  item:Item; target:string; marked:boolean; action:'keep'|'edit'|'new'; version:number;
  choices:ChoicesDraft; note:string; override:string; overrideFor?:string; manual?:boolean; skipped?:boolean; manualTarget?:boolean; done?:boolean; unchanged?:boolean; cycle?:string;
};
type Props = {data:Data; character:Character; pending:boolean; run:Run; savedClose:()=>void; onDirty:(dirty:boolean)=>void; back:()=>void};
const bool = (value:boolean|null|undefined) => value == null ? '' : String(value);
const typeFor = (slot:string) => slot.startsWith('ring') ? 'ring' : slot;
const onlineKey = 'mingyi.lookup.v1';

function initialMatch(data:Data, item:Item, detail?:Detail):Match {
  const ring = positions[item.nPos] === 'ring';
  const valid = detail && matches(item,detail) ? detail : undefined;
  return {cycle_origin_id:data.cycleId,catalog_constitution:valid?.amounts?.atVitalityBase??null,name:valid?.name??'',
    green_stats_ok:bool(valid?.green), has_constitution_socket:ring ? 'false' : bool(valid?.socket),
    detail:valid, grade:valid?.grade,  origin:valid ? '魔盒' : '待补',
    conflict:!eligible(item) || (detail && !valid) ? '类型、部位或变体不符，请核对实物' : '' };
}

export function MingyiImport({data,character,pending,run,savedClose,onDirty,back}:Props) {
  const [code,setCode] = useState('');
  const [allowed,setAllowed] = useState<boolean|null>(null);
  const [online,setOnline] = useState(false);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const [noChange,setNoChange]=useState<{drafts:Draft[];info:Record<string,Match>}>();
  const [drafts,setRows] = useState<Draft[]>([]);
  const [info,setInfo] = useState<Record<string,Match>>({});
  const [templates,setTemplates] = useState<Record<string,Template[]>>({});
  const [bulk,setBulk]=useState(false);
  const [showAll,setShowAll] = useState(false);
  const [open,setOpen] = useState('');
  const [uniform,setUniform] = useState({grade:'',has_constitution_socket:'',green_stats_ok:''});
  const generation = useRef(0);
  const base = '/accounts/'+data.accountId+'/characters/'+character.id+'/equipment-batch';
  const cells = data.matrix!.cells[character.id];
  function automatic(r:Draft):Draft {
    if(!r.target||r.done||r.skipped||r.manual)return r;
    const m=info[itemKey(r.item)], cell=cells[r.target], old=cell.equipment;
    const same=old && !!m.name.trim() && old.name===m.name.trim() && old.actual_grade===m.grade;
    const changed=same && ((r.cycle!=null && r.cycle!==old.cycle_origin_id) || String(old.has_constitution_socket)!==m.has_constitution_socket ||
      String(old.green_stats_ok)!==m.green_stats_ok || (m.catalog_constitution!=null && old.catalog_constitution!==m.catalog_constitution));
    const ready=!problem(r);
    return {...r,action:!ready?'keep':!same?'new':changed?'edit':'keep',
      unchanged:!!(ready&&same&&!changed),choices:draftChoices(same?cell.choices:null),
      note:same?old.note:'',override:same?old.base_constitution_override?.toString()??'':'',
      overrideFor:undefined};
  }
  const rows=drafts.map(automatic);
  const dirty = !!code || rows.some(r=>!r.done&&!r.unchanged&&!r.skipped) || busy;
  const openType = typeFor(open);
  useEffect(()=>{
    if (!openType || templates[openType]) return;
    let active=true;
    api<Template[]>('/templates?equipment_type='+openType).then(list=>{
      if(active) setTemplates(old=>({...old,[openType]:list}));
    }).catch(()=>{if(active)setNotice('个人模板加载失败，重新展开可重试，也可手填。');});
    return ()=>{active=false;};
  },[openType,templates]);
  useEffect(()=>{ onDirty(dirty); return ()=>onDirty(false); },[dirty,onDirty]);
  useEffect(()=>{
    let active = true;
    api<{enabled:boolean}>('/catalog/status').then(result=>{
      if (!active) return;
      setAllowed(result.enabled);
      try { setOnline(result.enabled && localStorage.getItem(onlineKey)!=='0'); } catch { /* offline */ }
    }).catch(()=>{if(active)setAllowed(false);});
    return ()=>{active=false;generation.current++;};
  },[]);
  function changeOnline(value:boolean) {
    setOnline(value);
    try { localStorage.setItem(onlineKey,value?'1':'0'); } catch { /* session only */ }
    if (!value && busy) { generation.current++; setBusy(false); setNotice('联网匹配已停止，请重新解析。'); }
  }
  function reset(exit:boolean) {
    if (dirty && !window.confirm('放弃本次导入草稿？已保存的装备不会改变。')) return;
    generation.current++;
    setNoChange(undefined);setBulk(false); setBusy(false); setCode(''); setRows([]); setInfo({}); setNotice(''); setOpen('');
    setUniform({grade:'',has_constitution_socket:'',green_stats_ok:''});
    if (exit) back();
  }
  async function parse() {
    const token = ++generation.current;
    setBusy(true); setNotice('');
    try {
      const {items,skipped} = await decodeMingyi(code);
      if (token!==generation.current) return;
      const notes:string[] = [];
      if (skipped.length) notes.push('跳过位置 '+skipped.join('、')+'（空槽、弹药或未映射）');
      const found:Record<string,Match> = {};
      for (const item of items) found[itemKey(item)] = initialMatch(data,item);
      if (allowed && online) {
        for (const group of groups(items)) {
          if (token!==generation.current) return;
          try {
            const details = await api<Detail[]>('/catalog/lookup','POST',group);
            for (const item of items.filter(i=>i.dwTabType===group.kind && eligible(i) && group.ids.includes(i.dwTabIndex)))
              found[itemKey(item)] = initialMatch(data,item,details.find(d=>d.id===item.dwTabIndex));
          } catch (error) {
            notes.push(error instanceof Error ? error.message : '魔盒查询失败');
            if (!(error instanceof ApiError) || [0,401,403,429].includes(error.status)) break;
          }
        }
      } else notes.push('未联网，可选个人模板或手填');
      if (token!==generation.current) return;
      type OriginMatch = Pick<Template,'name'|'actual_grade'|'equipment_type'|'cycle_origin_id'>;
      const names=[...new Set(Object.values(found).map(m=>m.name).filter(Boolean))];
      let origins:OriginMatch[]=[];
      if(names.length && data.workspace.cycles.length>1) {
        try { origins=await api<OriginMatch[]>('/template-origins','POST',names); }
        catch { notes.push('历史周期读取失败，请核对新件的原周期'); }
      }
      if(token!==generation.current)return;
      setTemplates({}); setShowAll(false); setCode('');
      const dual = items.filter(i=>positions[i.nPos]==='weapon').length>1;
      const rings=items.filter(i=>positions[i.nPos]==='ring');
      const remaining=['ring1','ring2'];
      const paired=new Map<Item,string>();
      function pair(item:Item,index:number) {
        paired.set(item,remaining.splice(index,1)[0]);
      }
      // Reserve every known match before filling holes, even if a new item came first.
      for(const item of rings) {
        const m=found[itemKey(item)];
        if(!m.detail||!m.name)continue;
        const index=remaining.findIndex(key=>{
          const old=cells[key].equipment;
          return old?.name===m.name && old.actual_grade===m.grade;
        });
        if(index>=0)pair(item,index);
      }
      const pendingRings=rings.filter(item=>!paired.has(item));
      const ambiguous=remaining.length===2 && remaining.every(key=>cells[key].equipment) &&
        (pendingRings.length===1 || pendingRings.some(item=>!found[itemKey(item)].detail));
      if(ambiguous)notes.push('无法确定要替换哪枚戒指。请在原戒指旁选新件，未选的保留。');
      else {
        // Prefer the empty slot for a known candidate when the other one needs manual input.
        pendingRings.sort((a,b)=>Number(!!found[itemKey(b)].detail)-Number(!!found[itemKey(a)].detail));
        for(const item of pendingRings)pair(item,Math.max(0,remaining.findIndex(key=>!cells[key].equipment)));
      }
      const drafts = items.map((item):Draft=>{
        const slot = positions[item.nPos];
        const target=slot==='ring'?(paired.get(item)??''):(slot==='weapon'&&dual?'':slot);
        const m=found[itemKey(item)], old=cells[target]?.equipment;
        const same=old && !!m.name && old.name===m.name && old.actual_grade===m.grade;
        const candidates=origins.filter(t=>t.name===m.name && t.actual_grade===m.grade && t.equipment_type===slot);
        if(!same && candidates.length===1) m.cycle_origin_id=candidates[0].cycle_origin_id;
        if(!same && candidates.length>1) m.conflict='同款有多个原周期，请选择后核对';
        if(same && old.catalog_constitution!=null && m.catalog_constitution!=null && old.catalog_constitution!==m.catalog_constitution)
          m.conflict='已存基础体质 '+old.catalog_constitution+' 与魔盒不同，请核对是否更正';
        return {item,target,manualTarget:slot==='ring'&&ambiguous,version:cells[target]?.version??0,action:'keep',marked:false,
          choices:draftChoices(),note:'',override:''};
      });
      if (dual) notes.push('两个武器位置有效，请指定一件并手动核对');
      setInfo(found); setRows(drafts); setNotice([...new Set(notes)].join(' · '));
    } catch (e) {
      if (token===generation.current) setNotice(e instanceof Error ? e.message : '解析失败');
    } finally { if(token===generation.current)setBusy(false); }
  }
  function patch(r:Draft,p:Partial<Draft>) {
    const custom='choices' in p||'note' in p||'override' in p;
    setRows(old=>old.map(x=>x.item===r.item?{...r,...(custom?{manual:true,unchanged:false}:{}),...p}:x));
  }
  function amend(r:Draft,p:Partial<Match>) {
    const key=itemKey(r.item);
    setInfo(old=>({...old,[key]:{...old[key],...p}}));
  }
  function resetMatch(r:Draft) {
    const key=itemKey(r.item);
    const shared=rows.filter(x=>!x.done && itemKey(x.item)===key).length>1;
    if (!window.confirm((shared?'两枚同款戒指共用静态属性。':'')+'重新填写品级、名称、孔和绿字？附加配置不变。')) return;
    setInfo(old=>{
      const fresh=initialMatch(data,r.item,old[key].detail);
      if (old[key].conflict) fresh.conflict=old[key].conflict;
      return {...old,[key]:fresh};
    });
  }
  function choose(r:Draft,action:'edit'|'new'|'auto'):Draft {
    const old=action==='edit'?cells[r.target].equipment:null;
    return {...r,action:action==='auto'?'keep':action,manual:action!=='auto',skipped:false,unchanged:false,
      choices:draftChoices(old?cells[r.target].choices:null),note:old?.note??'',
      override:old?.base_constitution_override?.toString()??'',overrideFor:undefined};
  }
  function changeActions(list:Draft[],action:'edit'|'new'|'auto') {
    if(action!=='auto')list=list.filter(r=>r.action!==action||r.skipped);
    if(list.some(r=>r.manual&&(r.note||r.override||JSON.stringify(r.choices)!==JSON.stringify(draftChoices()))) &&
        !window.confirm('切换处理方式会重置所选行的备注、体质覆盖和附加配置草稿，继续？'))return;
    setRows(rows.map(r=>list.includes(r)?choose(r,action):r));
  }
  function chooseTemplate(r:Draft,t:Template) {
    const m=info[itemKey(r.item)];
    if (!t) return;
    if ((m.grade && m.grade!==t.actual_grade) || (m.name && m.name!==t.name && t.name) ||
        (m.green_stats_ok && m.green_stats_ok!==String(t.green_stats_ok)) ||
        (m.has_constitution_socket && m.has_constitution_socket!==String(t.has_constitution_socket)) ||
        (m.catalog_constitution!=null && t.catalog_constitution!=null && m.catalog_constitution!==t.catalog_constitution)) {
      amend(r,{conflict:'个人模板不一致：'+(t.name||t.short_label)+' · '+t.actual_grade+'品 · 孔'+(t.has_constitution_socket?'有':'无')+' · 绿字'+(t.green_stats_ok?'齐':'缺')+'。请手动核对'});
      return;
    }
    amend(r,{cycle_origin_id:t.cycle_origin_id,grade:t.actual_grade,catalog_constitution:m.catalog_constitution??t.catalog_constitution,name:m.name||t.name,
      green_stats_ok:String(t.green_stats_ok),has_constitution_socket:String(t.has_constitution_socket),
      origin:m.detail?'魔盒＋个人':'个人模板'});
  }
  const marked=rows.filter(r=>r.marked&&!r.skipped&&!r.done&&r.target&&!r.unchanged);
  function applyUniform() {
    const next={...info};
    for (const r of marked) {
      const m={...next[itemKey(r.item)]};
      if(!m.grade && uniform.grade) m.grade=Number(uniform.grade);
      if (!m.green_stats_ok) m.green_stats_ok=uniform.green_stats_ok;
      if (!m.has_constitution_socket) m.has_constitution_socket=uniform.has_constitution_socket;
      next[itemKey(r.item)]=m;
    }
    setInfo(next);
    setRows(rows.map(r=>({...r,marked:false})));
    setUniform({grade:'',has_constitution_socket:'',green_stats_ok:''});
  }
  function problem(r:Draft) {
    const m=info[itemKey(r.item)];
    if(r.skipped)return '';
    if (!r.target) return '待选位置';
    if (cells[r.target].version!==r.version) return '记录已变动';
    if (m.conflict) return '待核对';
    if(!m.grade||!Number.isInteger(m.grade)||m.grade<1||m.grade>2147483647)return '待填品级';
    if(!origin(r))return '待选周期';
    if (!m.has_constitution_socket || !m.green_stats_ok) return '待补属性';
    return '';
  }
  const todo=rows.filter(r=>!r.done&&!r.skipped&&r.target&&problem(r));
  const ready=rows.filter(r=>!r.done&&!r.skipped&&r.target&&!problem(r));
  const selected=ready.filter(r=>r.action!=='keep');
  const saved=rows.filter(r=>r.done);
  const available=(r:Draft)=>data.workspace.slots.find(s=>typeFor(s.key)===positions[r.item.nPos] && !rows.some(x=>x.target===s.key))?.key;
  const unresolved=rows.filter(r=>!r.done&&!r.target&&available(r));
  function locate(r:Draft) {
    const slot=r.target || available(r);
    if(!slot)return;
    if(r.target && ['待核对','待选周期','记录已变动'].includes(problem(r)))setOpen(slot);
    requestAnimationFrame(()=>{
      const row=document.getElementById('import-'+slot);
      row?.scrollIntoView({block:'center'});
      const control=row?.querySelector<HTMLElement>(':invalid')??row?.querySelector<HTMLElement>('.my-action summary')??row?.querySelector<HTMLElement>('select');
      control?.focus({preventScroll:true});
    });
  }
  function assign(slot:string,position:string) {
    const old=rows.find(x=>x.target===slot);
    if(old?.done || rows.some(x=>String(x.item.nPos)===position && x.target))return;
    if(old && !window.confirm('重新分配会清除该格的处理方式与附加配置草稿，继续？'))return;
    const cell=cells[slot];
    setOpen('');
    setRows(rows.map((x):Draft=>{
      if(x===old)return {item:x.item,manualTarget:x.manualTarget,target:'',version:0,action:'keep',choices:draftChoices(),note:'',override:'',marked:false};
      if(String(x.item.nPos)!==position)return x;
      return {item:x.item,manualTarget:x.manualTarget,target:slot,version:cell.version,action:'keep',choices:draftChoices(),note:'',override:'',marked:false};
    }));
  }
  function finishLater(){
    if(!dirty || window.confirm('放弃尚未保存的草稿并返回装备表？已保存的装备会保留。'))savedClose();
  }
  function identity(r:Draft) {
    const m=info[itemKey(r.item)], old=cells[r.target]?.equipment;
    return JSON.stringify([m.grade,m.name.trim()||old?.name||'']);
  }
  function mismatch(r:Draft) {
    const old=cells[r.target]?.equipment;
    return r.action==='edit' && old && identity(r)!==JSON.stringify([old.actual_grade,old.name||'']);
  }
  function effectiveOverride(r:Draft) {
    return r.overrideFor ? (r.overrideFor===identity(r)?r.override:'') : mismatch(r)?'':r.override;
  }
  function origin(r:Draft) {
    const old=cells[r.target]?.equipment;
    const same=old&&!!info[itemKey(r.item)].name.trim()&&identity(r)===JSON.stringify([old.actual_grade,old.name||'']);
    return r.cycle??((r.action==='edit'||(!r.manual&&same))?old?.cycle_origin_id:undefined)??info[itemKey(r.item)].cycle_origin_id;
  }
  function fields(r:Draft) {
    const m=info[itemKey(r.item)];
    const old=cells[r.target].equipment;
    const name=m.name.trim() || (r.action==='edit' ? cells[r.target].equipment?.name : '') || '';
    return {...fieldsFor(null),name,grade:String(m.grade),cycle_origin_id:origin(r),catalog_constitution:m.catalog_constitution??(r.action==='edit'&&old&&old.actual_grade===m.grade&&old.name===name?old.catalog_constitution:null),has_constitution_socket:m.has_constitution_socket,
      green_stats_ok:m.green_stats_ok,note:r.note,base_constitution_override:effectiveOverride(r)};
  }
  const skipped=rows.filter(r=>r.skipped&&!r.done);
  const pendingCount=todo.length+unresolved.length;
  const unchanged=ready.filter(r=>r.unchanged);
  const title=<strong className="my-target">{data.matrix!.account.name} · {character.name}</strong>;
  function risk(r:Draft) {
    const cell=cells[r.target], old=cell?.equipment;
    if(!old||!selected.includes(r))return '';
    const grade=info[itemKey(r.item)].grade!;
    const warnings:string[]=[];
    if(grade<old.actual_grade)warnings.push('降品 '+old.actual_grade+' → '+grade);
    if(r.action==='edit'&&old.base_constitution_override!=null&&effectiveOverride(r)==='')warnings.push('清除体质覆盖');
    if(r.action==='new'){
      if(cell.choices?.enchant.state==='configured')warnings.push('附魔 '+cell.choices.enchant.name);
      if(cell.choices?.rainbow.state==='configured')warnings.push('五彩石 '+cell.choices.rainbow.name);
      if(old.note)warnings.push('备注');
      if(old.base_constitution_override!=null)warnings.push('体质覆盖');
    }
    return warnings.join('、');
  }
  const identical=noChange?.drafts===drafts&&noChange.info===info;
  async function submit() {
    if(pending||!selected.length)return;
    let preview:Preview|undefined;
    const ok=await run(async()=>{
      const changes=selected.map(r=>{
        const msg=invalidDetail(fields(r),r.choices,r.target==='weapon');
        if(msg){setOpen(r.target);locate(r);throw new Error(data.workspace.slots.find(s=>s.key===r.target)?.name+'：'+msg);}
        return {slot:r.target,action:r.action,expected_version:r.version,choices:serializeChoices(r.choices),
          equipment:equipmentInput(fields(r),typeFor(r.target))};
      });
      preview=await api<Preview>(base+'/preview','POST',{rows:changes});
    },'',undefined,false);
    if(!ok||!preview)return;
    if(preview.unchanged||!preview.preview_id){setNoChange({drafts,info});return;}
    const warnings=preview.changes.flatMap(change=>{
      const row=selected.find(r=>r.target===change.slot)!;
      const warning=risk(row);
      return warning?[change.name+' · '+warning]:[];
    });
    if(warnings.length&&!window.confirm([data.matrix!.account.name+' · '+character.name+' · 导入 '+preview.changes.length+' 件',
      '请核对降品及不继承的旧配置：',...warnings,'确认备份并导入？'].join('\n')))return;
    const payload={request_id:requestId(),preview_id:preview.preview_id};
    await run(()=>api(base+'/apply','POST',payload),'茗伊穿戴已保存',()=>{
      if(!pendingCount){savedClose();return;}
      setRows(rows.map(r=>selected.includes(r)?{...r,done:true,action:'keep',marked:false}:r));
      setBulk(false);setOpen('');setNotice('已保存所选部位，可继续处理剩余装备。');
    });
  }
  if (!rows.length) return <section className="my-paste">
    <div className="my-bar">{title}<strong>① 粘贴配装码</strong></div>
    <p>配装码不含角色名。请确认茗伊「角色统计 → 装备统计」的角色和套装页与这里一致。</p>
    <textarea autoFocus aria-label="茗伊配装码" placeholder="粘贴完整配装码，在本机解码" rows={3} autoComplete="off" spellCheck={false}
      disabled={busy} value={code} onChange={e=>{setNotice('');setCode(e.target.value.slice(0,16385));}}/>
    {allowed ? <label className="check"><input type="checkbox" checked={online} onChange={e=>changeOnline(e.target.checked)}/>
      使用剑三魔盒匹配（只发送正式服装备类别和编号，对方可见服务器出口 IP）</label>
      : <p className="hint">{allowed===null?'正在检查匹配方式…':'魔盒查询未启用，可用个人装备模板或手填。'}</p>}
    {notice && <p role="alert" className="error">{notice}</p>}
    <div className="dialog-actions"><button onClick={()=>reset(true)}>返回手动录入</button>
      <button className="primary" disabled={busy||pending||allowed===null||!code.trim()} onClick={()=>void parse()}>{busy?'正在匹配…':'解析配装码'}</button></div>
  </section>;
  const targets = (kind:string) => rows.filter(r=>positions[r.item.nPos]===kind);
  return <section className="batch-editor my-import" aria-label="茗伊装备导入">
    <div className="my-bar">{title}<strong>② 核对并导入</strong>
      {unchanged.length>0&&<button disabled={pending} onClick={()=>setShowAll(!showAll)}>{showAll?'只看变化':'展开未变化项'}</button>}
      <button disabled={pending} onClick={()=>reset(false)}>换码</button>
      <button disabled={pending} onClick={()=>reset(true)}>手动录入</button>
    </div>
    {notice&&<div className="hint" role="status">{notice}</div>}
    {identical&&<strong>内容与当前记录相同，无需保存。</strong>}
    {unchanged.length===rows.length&&<strong>穿戴无变化，无需保存</strong>}
    <fieldset disabled={pending}>
    <div className="my-bar my-summary">
      {saved.length>0&&<strong>已保存 {saved.length} 格</strong>}
      {todo.length>0&&<button className="my-warning" onClick={()=>locate(todo[0])}>定位待处理 · {todo.length}</button>}
      {unresolved.length>0&&<button onClick={()=>locate(unresolved[0])}>待选位置 {unresolved.length}</button>}
      <span>新增 {selected.filter(r=>!cells[r.target].equipment).length} · 换新 {selected.filter(r=>cells[r.target].equipment&&r.action==='new').length} · 纠正 {selected.filter(r=>r.action==='edit').length} · 无变化 {unchanged.length} · 跳过 {skipped.length}</span>
      <button title="含已收起的同款，不含跳过和未解决项" disabled={!ready.some(r=>r.action!=='new')} onClick={()=>changeActions(ready,'new')}>全部换新</button>
      <button disabled={!rows.some(r=>!r.done&&r.manual&&!r.skipped)} onClick={()=>changeActions(rows.filter(r=>!r.done&&r.target&&!r.skipped&&r.manual),'auto')}>恢复自动判断</button>
      <button aria-expanded={bulk} onClick={()=>setBulk(!bulk)}>{bulk?'收起批量工具':'批量补缺'}</button>
    </div>
    {bulk&&<div className="batch-toolbar my-tools">
      {data.workspace.cycles.length>1&&<label>指定新件周期<select aria-label="导入新件周期" value="" onChange={e=>{
        const cycle=e.target.value;
        if(cycle)setRows(rows.map(r=>selected.includes(r)&&r.action==='new'?{...r,cycle}:r));
      }}><option value="">应用到新件</option>{data.workspace.cycles.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
      <select aria-label="选择填值范围" value="" onChange={e=>{
        const value=e.target.value;
        setRows(rows.map(r=>({...r,marked:!!r.target&&!r.done&&!r.skipped&&!r.unchanged&&value==='all'})));
      }}><option value="">勾选范围</option><option value="all">全部可选行</option><option value="none">取消勾选</option>
      </select>
      <input type="number" min="1" placeholder="补缺品级" aria-label="导入统一品级" value={uniform.grade} onChange={e=>setUniform({...uniform,grade:e.target.value})}/>
      <Flags m={uniform} set={p=>setUniform({...uniform,...p})} name="统一" ring={false}/>
      <button disabled={!marked.length||!Object.values(uniform).some(Boolean)} onClick={applyUniform}>填入勾选行 ({marked.length})</button>
      <small>只补空项，补齐后自动判断。</small>
    </div>}
    <div className="batch-scroll"><table className="daily-table my-table">
    <thead><tr>{bulk&&<th>补缺</th>}<th>部位</th><th>当前 → 候选</th><th>真实品级</th><th>体质孔</th><th>绿字</th><th>保存方式</th></tr></thead>
    <tbody>{data.workspace.slots.map(({key,name})=>{
      const kind=typeFor(key), options=targets(kind), cell=cells[key];
      const r=rows.find(x=>x.target===key);
      if(r?.unchanged && !r.skipped && open!==key && !showAll && !problem(r)) return null;
      const picker=(kind==='ring'?options.some(o=>o.manualTarget&&(!o.target||o===r)):options.length>1) &&
        <select aria-label={name+'对应位置'} value={r?.item.nPos??''} disabled={r?.done} onChange={e=>assign(key,e.target.value)}>
          <option value="">选择对应装备</option>{options.map(o=><option key={o.item.nPos} disabled={!!o.target&&o!==r} value={o.item.nPos}>
          {kind==='ring'?'':'位'+o.item.nPos+' · '}{info[itemKey(o.item)].name||'#'+o.item.dwTabIndex}</option>)}</select>;
      const current=cell.equipment?[cell.label,cell.equipment.name].filter(Boolean).join(' '):'空位';
      if(!r||r.done) return !r&&!picker&&!showAll?null:<tr id={'import-'+key} className="my-inactive" key={key}>{bulk&&<td/>}<th>{name}</th><td>{current}</td><td colSpan={4}>{r?.done?'已处理':picker||'保留'}</td></tr>;
      const m=info[itemKey(r.item)], issue=problem(r), item=r.item;
      const templatesForSlot=open===key?(templates[kind]??[]):[];
      return <Fragment key={key}><tr id={'import-'+key} className={'my-row '+(issue?'my-issue':r.action!=='keep'?'batch-changed':'')}>
        {bulk&&<td className="my-mark"><input type="checkbox" disabled={r.unchanged||r.skipped} aria-label={name+'填值'} checked={r.marked} onChange={e=>patch(r,{marked:e.target.checked})}/></td>}
        <th>{name}{picker}</th>
        <td className="my-item"><button aria-label={name+'详情'} aria-expanded={open===key} onClick={()=>setOpen(open===key?'':key)}>{open===key?'收起':'详情'}</button>
          <span>{current||'空位'} → <b>{m.name||'#'+item.dwTabIndex}</b></span>
          {risk(r)&&<small className="my-warning">{risk(r)} · 请核对</small>}
          {!m.detail&&<small>{m.grade&&m.green_stats_ok&&m.has_constitution_socket?'补录 · 请核对':'未匹配，可手填或在详情选模板'}</small>}</td>
        <td data-label="品级"><input required aria-label={name+'导入品级'} type="number" min="1" max="2147483647" value={m.grade||''} onChange={e=>amend(r,{grade:Number(e.target.value),catalog_constitution:null,origin:'手填'})}/></td>
        <Flags m={m} set={p=>amend(r,{...p,origin:'手填'})} name={name} ring={kind==='ring'} cells/>
        <td className="my-action" data-label="处理">
          <details><summary aria-label={name+'导入处理'}>{r.skipped?'已跳过':issue|| (r.unchanged?'保留':r.action==='edit'?'纠正':cell.equipment?'换新':'新增')}</summary>
            <div onClick={e=>{if((e.target as HTMLElement).closest('button'))e.currentTarget.closest('details')!.open=false;}}>
              {r.manual&&<button onClick={()=>changeActions([r],'auto')}>自动判断</button>}
              {cell.equipment&&<button onClick={()=>changeActions([r],'edit')}>纠正同件</button>}
              <button onClick={()=>changeActions([r],'new')}>{cell.equipment?'换新件':'新增'}</button>
              {!r.skipped&&<button onClick={()=>patch(r,{skipped:true,marked:false})}>跳过</button>}
            </div>
          </details>
          {r.skipped&&<button onClick={()=>patch(r,{skipped:false})}>撤回跳过</button>}
          {mismatch(r)&&<small className="my-warning">名称或品级不同，建议换新。纠正沿用原件备注与附加配置。
            {cell.equipment?.base_constitution_override!=null&&<label className="check"><input type="checkbox" checked={effectiveOverride(r)===String(cell.equipment.base_constitution_override)}
              onChange={e=>patch(r,{override:e.target.checked?String(cell.equipment!.base_constitution_override):'',overrideFor:identity(r)})}/>沿用体质 {cell.equipment.base_constitution_override}</label>}
          </small>}
        </td>
      </tr>{open===key&&<tr className="batch-expanded"><td colSpan={bulk?7:6}>
        <p>位置 {item.nPos} · 编号 {item.dwTabType}/{item.dwTabIndex}/{item.dwTabSubIndex} · 精炼 {item.nStrengthLevel}/{item.nMaxStrengthLevel} · 镶嵌 {item.aDiamondEnchant.join('/')||'—'} · 永久附魔 {item.dwPermanentEnchantID} · 临时附魔 {item.dwTemporaryEnchantID}{kind==='weapon'&&' · 五彩石 '+item.dwItemFEAEnchantID}（仅供核对，不自动写入）</p>
        {m.conflict&&<p role="alert">{m.conflict} <button onClick={()=>amend(r,{conflict:''})}>已核对当前值</button></p>}
        {m.detail&&<p>魔盒 · {m.detail.name} · {m.detail.grade} 品 · {m.detail.hint||'途径未知'} · 体质孔 {kind==='ring'?'不适用':m.detail.socket==null?'未知':m.detail.socket?'有':'无'} · 绿字 {m.detail.green==null?'未知':m.detail.green?'齐':'缺'}</p>}
        <label>原周期<Origin data={data} label={name+'原周期'} value={origin(r)} change={cycle=>patch(r,{cycle,unchanged:false})}/></label>
        <p>装备基础体质 {m.catalog_constitution??'未知'} · 外防 {m.detail?.amounts?.atPhysicsShieldBase??'—'} · 内防 {m.detail?.amounts?.atMagicShield??'—'} · 加速 {m.detail?.amounts?.atHasteBase??'—'}</p>
        {r.version!==cell.version&&<button onClick={()=>patch(r,{...choose(r,'auto'),version:cell.version})}>采用最新穿戴并重新选择操作</button>}
        <div className="batch-toolbar"><select aria-label={name+'个人模板'} value="" onChange={e=>chooseTemplate(r,templatesForSlot.find(t=>t.id===e.target.value)!)}>
          <option value="">{!templates[kind]?'读取个人模板…':templatesForSlot.length?'个人模板（补缺）':'暂无适用模板'}</option>{templatesForSlot.map(t=><option key={t.id} value={t.id}>{t.name||'未命名'} · {t.actual_grade} · {t.has_constitution_socket?'有孔':'无孔'} · {t.green_stats_ok?'绿字齐':'绿字缺'}</option>)}</select>
          <button onClick={()=>resetMatch(r)}>重置候选</button>
          <label>名称<input maxLength={100} value={m.name} placeholder={r.action==='edit'?cell.equipment?.name:undefined} onChange={e=>amend(r,{name:e.target.value,origin:'手填'})}/></label>
          {r.action!=='keep'&&<><label>备注<input maxLength={2000} value={r.note} onChange={e=>patch(r,{note:e.target.value})}/></label>
          <label>体质覆盖<input type="number" min="0" value={effectiveOverride(r)} onChange={e=>patch(r,{override:e.target.value,overrideFor:identity(r)})}/></label></>}</div>
        {r.action!=='keep'&&<ChoicesFields value={r.choices} onChange={choices=>patch(r,{choices})} weapon={kind==='weapon'} cycleId={origin(r)} equipmentType={kind}/>}
      </td></tr>}</Fragment>;
    })}</tbody></table></div>
    <div className="dialog-actions">
      <button onClick={finishLater}>{saved.length||!dirty?'完成并返回':'取消导入'}</button>
      <small>仅更新穿戴 · 旧件不回库 · 保存前自动备份</small>
      {pendingCount>0&&<span className="my-warning">待处理 {pendingCount} 项不导入</span>}
      <button className="primary" disabled={!selected.length||identical} onClick={submit}>确认导入 ({selected.length})</button>
    </div>
    </fieldset>
  </section>;
}

function Flags({m,set,name,ring,cells=false}:{m:Pick<Match,'has_constitution_socket'|'green_stats_ok'>;
  set:(p:Partial<Pick<Match,'has_constitution_socket'|'green_stats_ok'>>)=>void;name:string;ring:boolean;cells?:boolean}) {
  const socket=ring?'—':<select required={cells} aria-label={name+'导入体质孔'} value={m.has_constitution_socket} onChange={e=>set({has_constitution_socket:e.target.value})}>
    <option value="">{cells?'未知':'体质孔'}</option><option value="true">有</option><option value="false">无</option></select>;
  const green=<select required={cells} aria-label={name+'导入绿字'} value={m.green_stats_ok} onChange={e=>set({green_stats_ok:e.target.value})}>
    <option value="">{cells?'未知':'绿字'}</option><option value="true">齐</option><option value="false">缺</option></select>;
  return cells?<><td data-label="体质孔">{socket}</td><td data-label="绿字">{green}</td></>:<>{socket}{green}</>;
}
