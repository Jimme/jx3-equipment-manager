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
  choices:ChoicesDraft; note:string; override:string; done?:boolean; unchanged?:boolean; cycle?:string;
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
  const [showAll,setShowAll] = useState(false);
  const [open,setOpen] = useState('');
  const [uniform,setUniform] = useState({grade:'',has_constitution_socket:'',green_stats_ok:''});
  const [preview,setPreview] = useState<Preview|null>(null);
  const [id,setId] = useState('');
  const generation = useRef(0);
  const base = '/accounts/'+data.accountId+'/characters/'+character.id+'/equipment-batch';
  const cells = data.matrix!.cells[character.id];
  const dirty = !!code || rows.length>0 || busy;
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
    setBusy(false); setCode(''); setRows([]); setInfo({}); setNotice(''); setOpen('');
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
      const equivalent=rings.length===2 && rings.every(i=>itemKey(i)===itemKey(rings[0]) &&
        i.dwPermanentEnchantID===rings[0].dwPermanentEnchantID && i.dwTemporaryEnchantID===rings[0].dwTemporaryEnchantID &&
        i.dwItemFEAEnchantID===rings[0].dwItemFEAEnchantID);
      const drafts = items.map((item):Draft=>{
        const slot = positions[item.nPos];
        const target=slot==='ring'?(equivalent?'ring'+(rings.indexOf(item)+1):''):(slot==='weapon'&&dual?'':slot);
        const m=found[itemKey(item)], old=cells[target]?.equipment;
        const same=old && old.name===m.name && old.actual_grade===m.grade;
        const candidates=origins.filter(t=>t.name===m.name && t.actual_grade===m.grade && t.equipment_type===slot);
        if(!same && candidates.length===1) m.cycle_origin_id=candidates[0].cycle_origin_id;
        if(!same && candidates.length>1) m.conflict='同款有多个原周期，请选择后核对';
        if(same && old.catalog_constitution!=null && m.catalog_constitution!=null && old.catalog_constitution!==m.catalog_constitution)
          m.conflict='已存基础体质 '+old.catalog_constitution+' 与魔盒不同，请核对是否更正';
        if(old && !old.name && old.actual_grade===m.grade && m.detail)
          m.conflict='原装备未命名，请核对是纠正同件还是换新件';
        const complete=target && m.detail && !m.conflict && m.has_constitution_socket && m.green_stats_ok;
        const changed=same && (String(old.has_constitution_socket)!==m.has_constitution_socket ||
          String(old.green_stats_ok)!==m.green_stats_ok || (m.catalog_constitution!=null && old.catalog_constitution!==m.catalog_constitution));
        const action=!complete?'keep':!same?'new':changed?'edit':'keep';
        return {item,target,version:cells[target]?.version??0,action,marked:false,cycle:same?old.cycle_origin_id:undefined,unchanged:!!(same&&complete&&!changed),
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
    if(r.unchanged)patch(r,{unchanged:false});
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
    patch(r,{action,unchanged:false,cycle:old?.cycle_origin_id??r.cycle,choices:draftChoices(old?cell.choices:null),note:old?.note??'',
      override:old?.base_constitution_override?.toString()??'',version:cell.version});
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
  const marked=rows.filter(r=>r.marked&&!r.done);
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
    if (!r.target) return '待选位置';
    if (cells[r.target].version!==r.version) return '记录已变动';
    if (m.conflict) return '待核对';
    if(!m.grade||!Number.isInteger(m.grade)||m.grade<1||m.grade>2147483647)return '待填品级';
    if(!(r.cycle??m.cycle_origin_id))return '待选周期';
    if (!m.has_constitution_socket || !m.green_stats_ok) return '待补属性';
    return '';
  }
  const ready=rows.filter(r=>!r.done && !problem(r));
  function fields(r:Draft) {
    const m=info[itemKey(r.item)];
    const old=cells[r.target].equipment;
    const name=m.name.trim() || (r.action==='edit' ? cells[r.target].equipment?.name : '') || '';
    return {...fieldsFor(null),name,grade:String(m.grade),cycle_origin_id:r.cycle??m.cycle_origin_id,catalog_constitution:m.catalog_constitution??(r.action==='edit'&&old&&old.actual_grade===m.grade&&old.name===name?old.catalog_constitution:null),has_constitution_socket:m.has_constitution_socket,
      green_stats_ok:m.green_stats_ok,note:r.note,base_constitution_override:r.override};
  }
  function review() {
    void run(async()=>{
      if (mappings.some(r=>positions[r.item.nPos]==='weapon') && !rows.some(r=>r.target==='weapon'))
        throw new Error('有两件武器，请先指定要核对的武器位置，仍可选择保留原穿戴。');
      const changes=selected.map(r=>{
        const msg=problem(r)||invalidDetail(fields(r),r.choices,r.target==='weapon');
        if(msg) { setOpen(r.target);throw new Error(data.workspace.slots.find(s=>s.key===r.target)?.name+'：'+msg); }
        return {slot:r.target,action:r.action,expected_version:r.version,choices:serializeChoices(r.choices),
          equipment:equipmentInput(fields(r),typeFor(r.target))};
      });
      const result=await api<Preview>(base+'/preview','POST',{rows:changes});
      setPreview(result);setId(requestId());
    },'',undefined,false);
  }
  function finish() {
    if (!rows.some(r=>!r.done && r.action==='keep' && !r.unchanged && (r.target || positions[r.item.nPos]==='ring'))) {savedClose();return;}
    setRows(old=>old.map(r=>r.action==='keep'?r:{...r,done:true,action:'keep',marked:false}));
    setPreview(null);setOpen('');setNotice('已保存所选行，未选草稿仍保留。');
  }
  const title=<strong>{data.matrix!.account.name} · {character.name}</strong>;
  if (preview) return <section aria-label="茗伊导入预览">
    {title} · 修改 {preview.changes.length} 个部位，保留 {12-preview.changes.length} 个部位
    <p>仅更新穿戴，仓库和掉落不变，旧装备不回仓。若实际领用库存，请返回并改用「从仓库穿戴」。</p>
    <p className="hint">保留原样：{data.workspace.slots.filter(s=>!preview.changes.some(c=>c.slot===s.key)).map(s=>s.name).join('、')||'无'}。精炼和五行石不变，换件不继承附魔或五彩石。</p>
    <BatchChanges preview={preview} working={data}/>
    <div className="dialog-actions"><button disabled={pending} onClick={()=>setPreview(null)}>返回修改</button>
      <button className="primary" disabled={pending||preview.unchanged} onClick={()=>void run(()=>api(base+'/apply','POST',
        {request_id:id,preview_id:preview.preview_id}),'茗伊穿戴已保存',finish)}>确认整批保存并备份</button></div>
  </section>;
  if (!rows.length) return <section className="my-paste">
    {title} · 请核对茗伊「角色统计 → 装备统计」的套装页后导出。配装码不含角色名。
    <textarea autoFocus aria-label="茗伊配装码" placeholder="粘贴完整配装码，在本机解码" rows={3} autoComplete="off" spellCheck={false}
      disabled={busy} value={code} onChange={e=>{setNotice('');setCode(e.target.value.slice(0,16385));}}/>
    {allowed ? <label className="check"><input type="checkbox" checked={online} onChange={e=>changeOnline(e.target.checked)}/>
      使用剑三魔盒匹配（只发送正式服装备类别和编号，对方可见服务器出口 IP）</label>
      : <p className="hint">{allowed===null?'正在检查匹配方式…':'魔盒查询未启用，可用个人装备模板或手填。'}</p>}
    {notice && <p role="alert" className="error">{notice}</p>}
    <div className="dialog-actions"><button onClick={()=>reset(true)}>返回手动录入</button>
      <button className="primary" disabled={busy||pending||allowed===null||!code.trim()} onClick={()=>void parse()}>{busy?'正在匹配…':'解析配装码'}</button></div>
  </section>;
  const mappings = rows.filter(r=>!r.target);
  const targets = (kind:string) => rows.filter(r=>positions[r.item.nPos]===kind);
  return <section className="batch-editor my-import" aria-label="茗伊装备导入">
    <div className="batch-toolbar">{title} · {data.workspace.cycles.find(c=>c.id===data.cycleId)?.name}
      {rows.some(r=>r.unchanged)&&<button onClick={()=>setShowAll(!showAll)}>{showAll?'只看变化':'展开未变化项'}</button>}
      {rows.every(r=>r.unchanged)&&<strong>穿戴无变化，无需保存</strong>}
      <span className="hint">{notice}</span>
      <button disabled={pending} onClick={()=>reset(false)}>换码</button><button disabled={pending} onClick={()=>reset(true)}>返回手动录入</button></div>
    <fieldset disabled={pending}>
    <div className="batch-toolbar">
      {data.workspace.cycles.length>1 && <label>新件周期<Origin data={data} label="导入新件周期" value={rows.find(r=>r.action==='new')?.cycle??data.cycleId}
        change={cycle=>setRows(rows.map(r=>r.action==='new'?{...r,cycle}:r))}/></label>}
      <select aria-label="选择填值范围" value="" onChange={e=>{
        const value=e.target.value;
        setRows(rows.map(r=>({...r,marked:!!r.target&&!r.done&&value==='all'})));
      }}><option value="">勾选范围</option><option value="all">全部可选行</option><option value="none">取消勾选</option>
      </select>
      <input type="number" min="1" placeholder="补缺品级" aria-label="导入统一品级" value={uniform.grade} onChange={e=>setUniform({...uniform,grade:e.target.value})}/>
      <Flags m={uniform} set={p=>setUniform({...uniform,...p})} name="统一" ring={false}/>
      <button disabled={!marked.length||!Object.values(uniform).some(Boolean)} onClick={applyUniform}>填入勾选行 ({marked.length})</button>
      <small>只补空项，同款共享静态属性。填值不换装。</small>
    </div>
    <div className="batch-scroll"><table className="daily-table my-table">
    <thead><tr><th>填值</th><th>部位</th><th>当前 → 候选</th><th>真实品级</th><th>体质孔</th><th>绿字</th><th>处理</th></tr></thead>
    <tbody>{data.workspace.slots.map(({key,name})=>{
      const kind=typeFor(key), options=targets(kind), cell=cells[key];
      const r=rows.find(x=>x.target===key);
      if(r?.unchanged && !showAll && !problem(r)) return null;
      const picker=(kind==='ring'||options.length>1)&&options.length>0 &&
        <select aria-label={name+'对应位置'} value={r?.item.nPos??''} disabled={r?.done} onChange={e=>{
          const next=e.target.value;
          if(r && r.action!=='keep' && !window.confirm('更换对应位置会重置该格的换装操作和附加属性，继续？')) return;
          setRows(rows.map(x=>x===r?{...x,target:'',marked:false,action:'keep',choices:draftChoices(),note:'',override:''}:
            String(x.item.nPos)===next?{...x,target:key,version:cell.version,action:'keep'}:x));
        }}><option value="">跳过</option>{options.map(o=><option key={o.item.nPos} disabled={!!o.target&&o!==r} value={o.item.nPos}>
          位{o.item.nPos} · {info[itemKey(o.item)].name||o.item.dwTabIndex}</option>)}</select>;
      const current=cell.equipment?.name||cell.label;
      if(!r||r.done) return <tr key={key}><td/><th>{name}</th><td>{current}</td><td colSpan={4}>{r?.done?'已处理':picker||'保留'}</td></tr>;
      const m=info[itemKey(r.item)], issue=problem(r), item=r.item;
      const templatesForSlot=open===key?(templates[kind]??[]):[];
      return <Fragment key={key}><tr className={r.action!=='keep'?'batch-changed':''}>
        <td><input type="checkbox" aria-label={name+'填值'} checked={r.marked} onChange={e=>patch(r,{marked:e.target.checked})}/></td>
        <th>{name}{picker}</th><td><button className="quiet-button" aria-expanded={open===key} onClick={()=>setOpen(open===key?'':key)}>
          {current} → {m.name||'#'+item.dwTabIndex} · {m.origin==='待补'&&m.grade?'手填':m.origin} ▾</button>
          {m.detail?.hint && <small>{m.detail.hint}</small>}</td>
        <td><input aria-label={name+'导入品级'} style={{width:'100%'}} type="number" min="1" max="2147483647" value={m.grade||''} onChange={e=>amend(r,{grade:Number(e.target.value),catalog_constitution:null,origin:'手填'})}/></td>
        <Flags m={m} set={p=>amend(r,{...p,origin:'手填'})} name={name} ring={kind==='ring'} cells/>
        <td><select aria-label={name+'导入处理'} value={r.action} onChange={e=>{
          if(r.action!=='keep' && !window.confirm('切换处理方式将重置本格备注、体质覆盖和附加配置，继续？'))return;
          selectAction(r,e.target.value as Draft['action']);
        }}>
          <option value="keep">保留</option><option value="new">{cell.equipment?'换新件':'新增'}</option>
          {cell.equipment&&<option value="edit">纠正同件</option>}</select>
          {issue&&<button className="quiet-button" onClick={()=>setOpen(key)}>{issue}</button>}</td>
      </tr>{open===key&&<tr className="batch-expanded"><td colSpan={7}>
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
          <label>体质覆盖<input type="number" min="0" value={r.override} onChange={e=>patch(r,{override:e.target.value})}/></label></>}</div>
        {r.action!=='keep'&&<ChoicesFields value={r.choices} onChange={choices=>patch(r,{choices})} weapon={kind==='weapon'} cycleId={r.cycle??m.cycle_origin_id} equipmentType={kind}/>}
      </td></tr>}</Fragment>;
    })}</tbody></table></div>
    <div className="dialog-actions"><small>待补 {rows.filter(r=>r.target&&!r.done&&problem(r)).length} · 未分配 {mappings.length} · 保留 {12-selected.length}</small>
      {marked.some(r=>cells[r.target]?.equipment)&&<button disabled={!marked.some(r=>ready.includes(r)&&r.action==='keep')} onClick={()=>setRows(rows.map(r=>r.marked&&ready.includes(r)&&r.action==='keep'?{...r,action:'new',choices:draftChoices(),note:'',override:''}:r))}>勾选的就绪行换新件</button>}
      <button disabled={!ready.some(r=>!cells[r.target].equipment&&r.action==='keep')} onClick={()=>setRows(rows.map(r=>ready.includes(r)&&!cells[r.target].equipment&&r.action==='keep'?{...r,action:'new'}:r))}>新增已核实空位</button>
      <button className="primary" disabled={!selected.length} onClick={review}>预览导入 ({selected.length})</button></div>
    </fieldset>
  </section>;
}

function Flags({m,set,name,ring,cells=false}:{m:Pick<Match,'has_constitution_socket'|'green_stats_ok'>;
  set:(p:Partial<Pick<Match,'has_constitution_socket'|'green_stats_ok'>>)=>void;name:string;ring:boolean;cells?:boolean}) {
  const socket=ring?'—':<select aria-label={name+'导入体质孔'} value={m.has_constitution_socket} onChange={e=>set({has_constitution_socket:e.target.value})}>
    <option value="">{cells?'未知':'体质孔'}</option><option value="true">有</option><option value="false">无</option></select>;
  const green=<select aria-label={name+'导入绿字'} value={m.green_stats_ok} onChange={e=>set({green_stats_ok:e.target.value})}>
    <option value="">{cells?'未知':'绿字'}</option><option value="true">齐</option><option value="false">缺</option></select>;
  return cells?<><td>{socket}</td><td>{green}</td></>:<>{socket}{green}</>;
}
