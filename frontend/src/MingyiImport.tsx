import {Origin} from './GradeFields';
import { Fragment, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { BatchChanges, type Preview } from './BatchChanges';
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
  choices:ChoicesDraft; note:string; override:string; overrideFor?:string; previousAction?:Draft["action"]; skipped?:boolean; manualTarget?:boolean; done?:boolean; unchanged?:boolean; cycle?:string;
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
  const [rows,setRows] = useState<Draft[]>([]);
  const [info,setInfo] = useState<Record<string,Match>>({});
  const [templates,setTemplates] = useState<Record<string,Template[]>>({});
  const [bulk,setBulk]=useState(false);
  const [showAll,setShowAll] = useState(false);
  const [open,setOpen] = useState('');
  const [uniform,setUniform] = useState({grade:'',has_constitution_socket:'',green_stats_ok:''});
  const [preview,setPreview] = useState<Preview|null>(null);
  const [id,setId] = useState('');
  const generation = useRef(0);
  const base = '/accounts/'+data.accountId+'/characters/'+character.id+'/equipment-batch';
  const cells = data.matrix!.cells[character.id];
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
    setBulk(false); setBusy(false); setCode(''); setRows([]); setInfo({}); setNotice(''); setOpen('');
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
        const unnamed=old && !old.name && old.actual_grade===m.grade;
        const complete=target && m.detail && !m.conflict && m.has_constitution_socket && m.green_stats_ok;
        const changed=same && (String(old.has_constitution_socket)!==m.has_constitution_socket ||
          String(old.green_stats_ok)!==m.green_stats_ok || (m.catalog_constitution!=null && old.catalog_constitution!==m.catalog_constitution));
        const action=!complete||unnamed?'keep':!same?'new':changed?'edit':'keep';
        return {item,target,manualTarget:slot==='ring'&&ambiguous,version:cells[target]?.version??0,action,marked:false,cycle:same?old.cycle_origin_id:undefined,unchanged:!!(same&&complete&&!changed),
          choices:draftChoices(same?cells[target].choices:null),note:same?old.note:'',override:same?old.base_constitution_override?.toString()??'':''};
      });
      if (dual) notes.push('两个武器位置有效，请指定一件并手动核对');
      setInfo(found); setRows(drafts); setNotice([...new Set(notes)].join(' · '));
    } catch (e) {
      if (token===generation.current) setNotice(e instanceof Error ? e.message : '解析失败');
    } finally { if(token===generation.current)setBusy(false); }
  }
  function patch(r:Draft,p:Partial<Draft>) {
    setRows(old=>old.map(x=>x===r?{...x,...p}:x));
  }
  function amend(r:Draft,p:Partial<Match>) {
    const key=itemKey(r.item);
    setRows(old=>old.map(x=>x.done||itemKey(x.item)!==key?x:{...x,unchanged:false}));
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
  function selectAction(r:Draft,action:Draft['action']) {
    const cell=cells[r.target];
    const old=action==='edit'?cell.equipment:null;
    patch(r,{action,skipped:action==='keep' && r.version===cell.version,unchanged:false,cycle:old?.cycle_origin_id??(r.action==='edit'?undefined:r.cycle),choices:draftChoices(old?cell.choices:null),note:old?.note??'',
      override:old?.base_constitution_override?.toString()??'',overrideFor:undefined,previousAction:undefined,version:cell.version});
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
  const marked=rows.filter(r=>r.marked&&!r.done&&r.target&&!r.unchanged);
  const selected=rows.filter(r=>r.action!=='keep'&&!r.done);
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
    setUniform({grade:'',has_constitution_socket:'',green_stats_ok:''});
  }
  function problem(r:Draft) {
    const m=info[itemKey(r.item)];
    if(r.skipped)return '';
    if (!r.target) return '待选位置';
    if (cells[r.target].version!==r.version) return '记录已变动';
    if (m.conflict) return '待核对';
    const old=cells[r.target].equipment;
    if(r.action==='keep' && !old?.name && old?.actual_grade===m.grade && old && m.detail) return '选同件或换新';
    if(!m.grade||!Number.isInteger(m.grade)||m.grade<1||m.grade>2147483647)return '待填品级';
    if(!(r.cycle??m.cycle_origin_id))return '待选周期';
    if (!m.has_constitution_socket || !m.green_stats_ok) return '待补属性';
    return '';
  }
  const todo=rows.filter(r=>!r.done && !r.skipped && r.target && (!!problem(r) || (!r.unchanged && r.action==='keep')));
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
      const control=row?.querySelector<HTMLElement>(':invalid')??row?.querySelector<HTMLElement>('.my-action select')??row?.querySelector<HTMLElement>('select');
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
      const m=info[itemKey(x.item)], prev=cell.equipment;
      const check=prev && prev.actual_grade===m.grade && (!prev.name||prev.name===m.name);
      const action=m.detail&&!m.conflict&&m.has_constitution_socket&&m.green_stats_ok&&!check?'new':'keep';
      return {item:x.item,manualTarget:x.manualTarget,target:slot,version:cell.version,action,choices:draftChoices(),note:'',override:'',marked:false};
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
  function fields(r:Draft) {
    const m=info[itemKey(r.item)];
    const old=cells[r.target].equipment;
    const name=m.name.trim() || (r.action==='edit' ? cells[r.target].equipment?.name : '') || '';
    return {...fieldsFor(null),name,grade:String(m.grade),cycle_origin_id:r.cycle??m.cycle_origin_id,catalog_constitution:m.catalog_constitution??(r.action==='edit'&&old&&old.actual_grade===m.grade&&old.name===name?old.catalog_constitution:null),has_constitution_socket:m.has_constitution_socket,
      green_stats_ok:m.green_stats_ok,note:r.note,base_constitution_override:effectiveOverride(r)};
  }
  const blockedRows=selected.filter(r=>problem(r)||invalidDetail(fields(r),r.choices,r.target==='weapon'));
  function review() {
    void run(async()=>{
      const changes=selected.map(r=>{
        const msg=problem(r)||invalidDetail(fields(r),r.choices,r.target==='weapon');
        if(msg) { setOpen(r.target);locate(r);throw new Error(data.workspace.slots.find(s=>s.key===r.target)?.name+'：'+msg); }
        return {slot:r.target,action:r.action,expected_version:r.version,choices:serializeChoices(r.choices),
          equipment:equipmentInput(fields(r),typeFor(r.target))};
      });
      const result=await api<Preview>(base+'/preview','POST',{rows:changes});
      setPreview(result);setId(requestId());
    },'',undefined,false);
  }
  function finish() {
    if (!todo.some(r=>r.action==='keep') && !unresolved.length) {savedClose();return;}
    setBulk(false);
    setRows(old=>old.map(r=>r.action==='keep'?r:{...r,done:true,action:'keep',marked:false}));
    setPreview(null);setOpen('');setNotice('已保存所选部位，可继续处理剩余装备。');
  }
  const title=<strong className="my-target">{data.matrix!.account.name} · {character.name}</strong>;
  const lower=preview?.changes.filter(c=>c.before_equipment && c.after_equipment && c.before_equipment.actual_grade>c.after_equipment.actual_grade)??[];
  const skipped=rows.filter(r=>r.skipped&&!r.done);
  const pendingCount=todo.filter(r=>r.action==='keep').length+unresolved.length;
  const retained=preview?data.workspace.slots.filter(s=>!preview.changes.some(c=>c.name===s.name)):[];
  if (preview) return <section className="batch-editor my-preview" aria-label="茗伊导入预览">
    <div className="my-bar">{title}<strong>③ 确认保存</strong>修改 {preview.changes.length} 个部位，保留 {12-preview.changes.length} 个部位</div>
    {lower.length>0&&<div className="my-warning" role="alert"><strong>有 {lower.length} 件品级降低，请核对目标角色和套装页。</strong>
      {lower.map(c=>c.name+' '+c.before_equipment!.actual_grade+' → '+c.after_equipment!.actual_grade).join('、')}</div>}
    <div className="my-bar">
      新增 {preview.changes.filter(c=>!c.before_equipment).length} · 换新 {preview.changes.filter(c=>c.before_equipment&&c.action==='new').length} · 纠正 {preview.changes.filter(c=>c.action==='edit').length} · 待补 {pendingCount} · 跳过 {skipped.length}
      <small>只改穿戴，旧件不回库，换新不继承附魔与五彩石。</small>
    </div>
    <div className="batch-scroll">
    {retained.length>0&&<details className="hint"><summary>本次不改动 · {retained.length} 个部位</summary>
      {retained.map(s=>{const row=rows.find(r=>r.target===s.key);
        return <span key={s.key}>{s.name}（{row?.skipped?'已跳过':row?.done?'已处理':row?.unchanged?'无变化':row?'待核对':unresolved.some(u=>positions[u.item.nPos]===typeFor(s.key))?'待定位':'未提供'}） </span>})}</details>}
    <div className="import-changes">{preview.changes.map(c=>{
      const loss=c.action==='new'&&c.before_choices&&(c.before_choices.enchant.state==='configured'||c.before_choices.rainbow.state==='configured');
      return <div key={c.slot}><b>{c.name}</b><span>{!c.before_equipment?'新增':c.action==='edit'?'纠正':'换新'}</span>
        <span>{c.before} {c.before_equipment?.name} → <b>{c.after} {c.after_equipment?.name}</b></span>
        {loss&&<strong className="my-warning">旧件配置不继承 · {c.before_choices?.enchant.name} {c.before_choices?.rainbow.name}</strong>}
      </div>
    })}</div>
    {preview.unchanged?<p>内容与当前记录相同，无需保存。</p>:<details><summary>完整配置对照</summary><BatchChanges preview={preview} working={data}/></details>}</div>
    <div className="dialog-actions"><button disabled={pending} onClick={()=>setPreview(null)}>返回修改</button>
      <button className="primary" disabled={pending||preview.unchanged} onClick={()=>void run(()=>api(base+'/apply','POST',
        {request_id:id,preview_id:preview.preview_id}),'茗伊穿戴已保存',finish)}>确认整批保存并备份</button></div>
  </section>;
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
    <div className="my-bar">{title}<strong>② 核对装备</strong>
      {rows.some(r=>r.unchanged)&&<button disabled={pending} onClick={()=>setShowAll(!showAll)}>{showAll?'只看变化':'展开未变化项'}</button>}
      <button disabled={pending} onClick={()=>reset(false)}>换码</button>
      <button disabled={pending} onClick={()=>reset(true)}>返回手动录入</button>
    </div>
    {notice&&<div className="hint" role="status">{notice}</div>}
    {rows.every(r=>r.unchanged)&&<strong>穿戴无变化，无需保存</strong>}
    <fieldset disabled={pending}>
    <div className="my-bar my-summary">
      {saved.length>0&&<strong>已保存 {saved.length} 格</strong>}
      {todo.length>0&&<button className="my-warning" onClick={()=>locate(todo[0])}>定位待处理 · {todo.length}</button>}
      {unresolved.length>0&&<button onClick={()=>locate(unresolved[0])}>待选位置 {unresolved.length}</button>}
      <small>仅保存「新增、换新件、纠正同件」的行</small>
      <button aria-expanded={bulk} onClick={()=>setBulk(!bulk)}>{bulk?'收起批量工具':'批量补缺'}</button>
    </div>
    {bulk&&<div className="batch-toolbar my-tools">
      {data.workspace.cycles.length>1&&<label>指定新件周期<select aria-label="导入新件周期" value="" onChange={e=>{
        const cycle=e.target.value;
        if(cycle)setRows(rows.map(r=>r.action==='new'?{...r,cycle}:r));
      }}><option value="">应用到新件</option>{data.workspace.cycles.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
      <select aria-label="选择填值范围" value="" onChange={e=>{
        const value=e.target.value;
        setRows(rows.map(r=>({...r,marked:!!r.target&&!r.done&&!r.unchanged&&value==='all'})));
      }}><option value="">勾选范围</option><option value="all">全部可选行</option><option value="none">取消勾选</option>
      </select>
      <input type="number" min="1" placeholder="补缺品级" aria-label="导入统一品级" value={uniform.grade} onChange={e=>setUniform({...uniform,grade:e.target.value})}/>
      <Flags m={uniform} set={p=>setUniform({...uniform,...p})} name="统一" ring={false}/>
      <button disabled={!marked.length||!Object.values(uniform).some(Boolean)} onClick={applyUniform}>填入勾选行 ({marked.length})</button>
      <small>勾选只补空项，不改变保存方式。</small>
    </div>}
    <div className="batch-scroll"><table className="daily-table my-table">
    <thead><tr>{bulk&&<th>补缺</th>}<th>部位</th><th>当前 → 候选</th><th>真实品级</th><th>体质孔</th><th>绿字</th><th>保存方式</th></tr></thead>
    <tbody>{data.workspace.slots.map(({key,name})=>{
      const kind=typeFor(key), options=targets(kind), cell=cells[key];
      const r=rows.find(x=>x.target===key);
      if(r?.unchanged && !showAll && !problem(r)) return null;
      const picker=(kind==='ring'?options.some(o=>o.manualTarget&&(!o.target||o===r)):options.length>1) &&
        <select aria-label={name+'对应位置'} value={r?.item.nPos??''} disabled={r?.done} onChange={e=>assign(key,e.target.value)}>
          <option value="">选择对应装备</option>{options.map(o=><option key={o.item.nPos} disabled={!!o.target&&o!==r} value={o.item.nPos}>
          {kind==='ring'?'':'位'+o.item.nPos+' · '}{info[itemKey(o.item)].name||'#'+o.item.dwTabIndex}</option>)}</select>;
      const current=cell.equipment?.name||cell.label;
      if(!r||r.done) return !r&&!picker&&!showAll?null:<tr id={'import-'+key} className="my-inactive" key={key}>{bulk&&<td/>}<th>{name}</th><td>{current}</td><td colSpan={4}>{r?.done?'已处理':picker||'保留'}</td></tr>;
      const m=info[itemKey(r.item)], issue=problem(r), item=r.item;
      const templatesForSlot=open===key?(templates[kind]??[]):[];
      return <Fragment key={key}><tr id={'import-'+key} className={'my-row '+(issue?'my-issue':r.action!=='keep'?'batch-changed':'')}>
        {bulk&&<td className="my-mark"><input type="checkbox" disabled={r.unchanged} aria-label={name+'填值'} checked={r.marked} onChange={e=>patch(r,{marked:e.target.checked})}/></td>}
        <th>{name}{picker}</th>
        <td className="my-item"><button aria-label={name+'详情'} aria-expanded={open===key} onClick={()=>setOpen(open===key?'':key)}>{open===key?'收起':'详情'}</button>
          <span>{current||'空位'} → <b>{m.name||'#'+item.dwTabIndex}</b></span>
          {!m.detail&&<small>{m.grade&&m.green_stats_ok&&m.has_constitution_socket?'补录 · 请核对':'未匹配，可手填或在详情选模板'}</small>}</td>
        <td data-label="品级"><input required aria-label={name+'导入品级'} type="number" min="1" max="2147483647" value={m.grade||''} onChange={e=>amend(r,{grade:Number(e.target.value),catalog_constitution:null,origin:'手填'})}/></td>
        <Flags m={m} set={p=>amend(r,{...p,origin:'手填'})} name={name} ring={kind==='ring'} cells/>
        <td className="my-action" data-label="保存方式"><select aria-label={name+'导入处理'} value={r.skipped?'skip':r.action} onChange={e=>{
          if(e.target.value==='skip'){patch(r,{skipped:true,previousAction:r.action,action:'keep'});return;}
          if((r.action!=='keep'||r.skipped) && (r.note||r.override||JSON.stringify(r.choices)!==JSON.stringify(draftChoices())) && !window.confirm('切换处理方式将重置本格备注、体质覆盖和附加配置，继续？'))return;
          if(e.target.value==='keep')patch(r,{skipped:false,action:'keep'});
          else selectAction(r,e.target.value as Draft['action']);
        }}>
          <option value="keep" disabled>未采用</option><option value="skip">跳过 · 保留原件</option><option value="new">{cell.equipment?'换新件':'新增'}</option>
          {cell.equipment&&<option value="edit">纠正同件</option>}</select>
          {r.skipped&&<button onClick={()=>patch(r,{skipped:false,action:r.previousAction??'keep'})}>撤回跳过</button>}
          {mismatch(r)&&<small className="my-warning">名称或品级不同，建议换新。纠正沿用原周期、备注与附加配置。
            {cell.equipment?.base_constitution_override!=null&&<label className="check"><input type="checkbox" checked={effectiveOverride(r)===String(cell.equipment.base_constitution_override)}
              onChange={e=>patch(r,{override:e.target.checked?String(cell.equipment!.base_constitution_override):'',overrideFor:identity(r)})}/>沿用体质 {cell.equipment.base_constitution_override}</label>}
          </small>}
          {issue?<button className="my-warning" onClick={()=>{setOpen(key);locate(r);}}>{issue}</button>:
          !r.skipped&&!r.unchanged&&r.action==='keep'&&<button onClick={()=>selectAction(r,'new')}>{cell.equipment?'换新件':'采用'}</button>}</td>
      </tr>{open===key&&<tr className="batch-expanded"><td colSpan={bulk?7:6}>
        <p>位置 {item.nPos} · 编号 {item.dwTabType}/{item.dwTabIndex}/{item.dwTabSubIndex} · 精炼 {item.nStrengthLevel}/{item.nMaxStrengthLevel} · 镶嵌 {item.aDiamondEnchant.join('/')||'—'} · 永久附魔 {item.dwPermanentEnchantID} · 临时附魔 {item.dwTemporaryEnchantID}{kind==='weapon'&&' · 五彩石 '+item.dwItemFEAEnchantID}（仅供核对，不自动写入）</p>
        {m.conflict&&<p role="alert">{m.conflict} <button onClick={()=>amend(r,{conflict:''})}>已核对当前值</button></p>}
        {m.detail&&<p>魔盒 · {m.detail.name} · {m.detail.grade} 品 · {m.detail.hint||'途径未知'} · 体质孔 {kind==='ring'?'不适用':m.detail.socket==null?'未知':m.detail.socket?'有':'无'} · 绿字 {m.detail.green==null?'未知':m.detail.green?'齐':'缺'}</p>}
        <label>原周期<Origin data={data} label={name+'原周期'} value={r.cycle??m.cycle_origin_id} change={cycle=>patch(r,{cycle,unchanged:false})}/></label>
        <p>装备基础体质 {m.catalog_constitution??'未知'} · 外防 {m.detail?.amounts?.atPhysicsShieldBase??'—'} · 内防 {m.detail?.amounts?.atMagicShield??'—'} · 加速 {m.detail?.amounts?.atHasteBase??'—'}</p>
        {r.version!==cell.version&&<button onClick={()=>selectAction(r,'keep')}>采用最新穿戴并重新选择操作</button>}
        <div className="batch-toolbar"><select aria-label={name+'个人模板'} value="" onChange={e=>chooseTemplate(r,templatesForSlot.find(t=>t.id===e.target.value)!)}>
          <option value="">{!templates[kind]?'读取个人模板…':templatesForSlot.length?'个人模板（补缺）':'暂无适用模板'}</option>{templatesForSlot.map(t=><option key={t.id} value={t.id}>{t.name||'未命名'} · {t.actual_grade} · {t.has_constitution_socket?'有孔':'无孔'} · {t.green_stats_ok?'绿字齐':'绿字缺'}</option>)}</select>
          <button onClick={()=>resetMatch(r)}>重置候选</button>
          <label>名称<input maxLength={100} value={m.name} placeholder={r.action==='edit'?cell.equipment?.name:undefined} onChange={e=>amend(r,{name:e.target.value,origin:'手填'})}/></label>
          {r.action!=='keep'&&<><label>备注<input maxLength={2000} value={r.note} onChange={e=>patch(r,{note:e.target.value})}/></label>
          <label>体质覆盖<input type="number" min="0" value={effectiveOverride(r)} onChange={e=>patch(r,{override:e.target.value,overrideFor:identity(r)})}/></label></>}</div>
        {r.action!=='keep'&&<ChoicesFields value={r.choices} onChange={choices=>patch(r,{choices})} weapon={kind==='weapon'} cycleId={r.cycle??m.cycle_origin_id} equipmentType={kind}/>}
      </td></tr>}</Fragment>;
    })}</tbody></table></div>
    <div className="dialog-actions">
      <button onClick={finishLater}>{saved.length||!dirty?'完成并返回':'取消导入'}</button>
      <small>可预览 {selected.length-blockedRows.length} · 待补或核对 {pendingCount+blockedRows.length} · 跳过 {skipped.length}</small>
      {selected.length>0&&<small>其余 {12-selected.length} 格不改动</small>}
      <button className="primary" disabled={!selected.length} onClick={review}>{blockedRows.length?'预览导入前先核对 '+blockedRows.length+' 项（补齐或跳过）':'预览导入 ('+selected.length+')'}</button>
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
