import { useEffect, useRef, useState } from 'react';
import { api, optionalInteger } from './api';
import { requestId } from './requestId';
import { CycleDataEditor } from './CycleDataEditor';
import { CyclePreviewPanel } from './CyclePreviewPanel';
import type { Cycle, CycleData, CyclePreview, Data, Run } from './types';


export function CycleSettings({ data, run, pending, onDirty }: { data: Data; run: Run; pending: boolean; onDirty: (dirty: boolean) => void }) {
  const [cycleId,setCycleId] = useState(data.cycleId);
  const [config,setConfig] = useState<CycleData | null>(null);
  const [loading,setLoading] = useState(false);
  const [loadError,setLoadError] = useState('');
  const [form,setForm] = useState<'create'|'rename'|'copy'|null>(data.cycleId ? null : 'create');
  const [name,setName] = useState('');
  const [createId,setCreateId] = useState(requestId);
  useEffect(()=>setCreateId(requestId()),[form]);
  const [copyPreview,setCopyPreview] = useState<CyclePreview | null>(null);
  const [socketDraft, setSocketDraft] = useState<{ cycleId: string; version: number; types: string[] } | null>(null);
  const [dirty,setDirty] = useState(false);
  const [editorEpoch,setEditorEpoch] = useState(0);
  const nameDirty = !!form && name !== (form === 'rename' ? config?.cycle.name ?? '' : '');
  const unsaved = dirty || nameDirty || socketDraft !== null;
  const version = data.workspace.cycles.find(c => c.id === cycleId)?.version;
  const sequence = useRef(0);
  async function read(id: string) {
    const ticket=++sequence.current;
    if (!id) {setConfig(null);setLoading(false);setLoadError('');return true;}
    setLoading(true);setLoadError('');
    try {
      const result = await api<CycleData>(`/cycles/${id}/data`);
      if (ticket !== sequence.current) return false;
      setConfig(result);
      return true;
    }
    catch (e) {
      if (ticket === sequence.current) setLoadError(e instanceof Error ? e.message : '无法读取周期');
      return false;
    }
    finally {if (ticket===sequence.current) setLoading(false);}
  }
  useEffect(() => {
    if (!cycleId || version !== undefined) void read(cycleId);
    return () => { sequence.current += 1; };
  },[cycleId,version]);
  useEffect(() => {onDirty(unsaved);},[unsaved,onDirty]);
  useEffect(() => () => onDirty(false),[onDirty]);
  function applied(id: string) {
    setCopyPreview(null);
    setForm(null);
    if (id !== cycleId) setConfig(null);
    setCycleId(id);
  }
  const cycle=config?.cycle;
  const current=cycleId === data.workspace.active_cycle_id;
  const disabled=pending || loading;
  function changeCycle(id: string) {
    if (unsaved && !window.confirm('有未保存的输入，切换周期会丢弃。确定切换？')) return;
    setSocketDraft(null);setCycleId(id);setConfig(null);setCopyPreview(null);setForm(null);
  }
  function removeCycle() {
    if (!cycle || unsaved || !window.confirm(`删除空周期「${cycle.name}」？有引用或配置的周期可归档。`)) return;
    void run(async () => {
      const result = await api<{ active_cycle_id: string | null }>(`/cycles/${cycle.id}?expected_version=${cycle.version}`, 'DELETE');
      changeCycle(result.active_cycle_id ?? '');
      if (!result.active_cycle_id) {
        setName('');
        setForm('create');
      }
    }, '已删除空周期');
  }
  async function reloadConfig() {
    if (unsaved && !window.confirm('重新读取会丢弃未保存的输入，确定继续？')) return;
    if (await read(cycleId)) {
      setSocketDraft(null);
      setEditorEpoch(epoch => epoch + 1);
    }
  }
  return <>
    <div className="cycle-top">
    {data.workspace.cycles.length > 1 && <label>查看周期<select aria-label="查看周期" value={cycleId} disabled={disabled} onChange={e=>changeCycle(e.target.value)}>{data.workspace.cycles.map(c=><option key={c.id} value={c.id}>{c.name}{c.id===data.workspace.active_cycle_id?'（当前）':c.archived?'（已归档）':''}</option>)}</select></label>}
    {cycle && <div className="cycle-heading"><h3>{current?'当前周期：':'查看周期：'}{cycle.name}</h3>{cycle.archived && <span className="history-badge">已归档 · 只读</span>}</div>}
    {cycle && !form && !copyPreview && <div className="button-row">
      <button disabled={disabled || dirty || !!socketDraft} title={dirty?'先保存或取消未完成的编辑，再复制周期':undefined} onClick={()=>{setName('');setForm('copy');}}>复制为新周期</button>
      {!current && !cycle.archived && <button disabled={disabled} onClick={()=>void run(()=>api('/workspace/active-cycle','PUT',{cycle_id:cycleId}),'已切换当前周期')}>设为当前周期</button>}
      <button disabled={disabled || dirty || !!socketDraft} title={dirty?'先保存或取消未完成的编辑':undefined} onClick={()=>{setName('');setForm('create');}}>＋ 新建周期</button>
      <details className="cycle-management menu-disclosure"><summary>管理周期</summary><div className="button-row">{!cycle.archived && <button disabled={disabled || !!socketDraft}  onClick={()=>{setName(cycle.name);setForm('rename');}}>修改周期名称</button>}<button disabled={disabled || dirty || !!socketDraft || current} title={current?'当前使用的周期不能归档':undefined} onClick={()=>void run(()=>api(`/cycles/${cycleId}/archive`,'PUT',{expected_version:cycle.version,archived:!cycle.archived}),cycle.archived?'已恢复周期':'已归档周期')}>{cycle.archived?'恢复周期':'归档周期'}</button><button className="danger" disabled={disabled || unsaved} onClick={removeCycle}>删除空周期</button><button disabled={disabled} onClick={()=>void reloadConfig()}>重新读取</button></div></details>
    </div>}
    </div>
    {cycle && !form && !copyPreview && <details className="optional-fields menu-disclosure">
      <summary>达标时不要求体质孔 · {cycle.socket_exempt_types.split(',').filter(Boolean).length} 个部位</summary>
      <p className="hint">勾选没有带孔更优选项的部位。两个戒指自动跳过。实际孔状态和五行石体质仍按装备记录。</p>
      {!cycle.has_constitution_sockets && <p className="hint">旧版全周期设置已转换为各部位选项，请按实核对。旧版录入时保存为无孔的装备可逐件更正。</p>}
      <fieldset className="button-row" aria-label="达标时不要求体质孔的部位" disabled={disabled || cycle.archived || dirty}>
        {data.workspace.slots.filter(slot => !slot.key.startsWith('ring')).map(slot => {
          const types = socketDraft?.types ?? cycle.socket_exempt_types.split(',').filter(Boolean);
          return <label className="check" key={slot.key}><input type="checkbox" checked={types.includes(slot.key)} onChange={e => {
            const next = new Set(types);
            if (e.target.checked) next.add(slot.key);
            else next.delete(slot.key);
            const ordered = data.workspace.slots.map(item => item.key).filter(key => next.has(key));
            setSocketDraft(ordered.join(',') === cycle.socket_exempt_types ? null : {
              cycleId: cycle.id, version: socketDraft?.version ?? cycle.version, types: ordered,
            });
          }}/>{slot.name}</label>;
        })}
      </fieldset>
      {socketDraft && <div className="button-row">
        <button disabled={disabled} type="button" onClick={() => setSocketDraft(null)}>取消比较规则修改</button>
        <button disabled={disabled || cycle.archived || dirty} type="button" className="primary" onClick={() => void run(async () => {
          const prior = cycle.socket_exempt_types.split(',').filter(Boolean);
          const changed = [...prior.filter(t => !socketDraft.types.includes(t)), ...socketDraft.types.filter(t => !prior.includes(t))];
          const impact = await api<{scope:string; worn:number; warehouse:number; drops:number}>(`/cycles/${socketDraft.cycleId}/socket-impact?types=${changed.join(',')}`);
          if ((impact.worn || impact.warehouse || impact.drops) && !window.confirm(`影响穿戴 ${impact.worn} 格、仓库 ${impact.warehouse} 件、掉落 ${impact.drops} 件。确认调整比较规则？`)) throw new Error('已取消，比较规则草稿已保留');
          const saved = await api<Cycle>(`/cycles/${socketDraft.cycleId}`, 'PUT', { name: cycle.name, expected_scope: impact.scope, expected_version: socketDraft.version, socket_exempt_types: socketDraft.types.join(',') });
          setConfig(old => old?.cycle.id === saved.id ? { ...old, cycle: saved } : old);
          setSocketDraft(null);
        }, '已更新周期体质孔规则')}>保存比较规则</button>
      </div>}
    </details>}
    {loadError && <p role="alert" className="message error">{loadError}<button disabled={disabled} onClick={()=>void read(cycleId)}>重试读取</button></p>}
    {loading && <p role="status" className="hint">正在读取周期配置…</p>}
    {form && !copyPreview && <form className="inline-form" onSubmit={e=>{e.preventDefault();void run(async()=>{
      if(form==='copy') setCopyPreview(await api<CyclePreview>(`/cycles/${cycleId}/copy-preview`,'POST',{name,expected_version:cycle!.version}));
      else {const result=await api<{id:string}>(form==='rename'?`/cycles/${cycleId}`:'/cycles',form==='rename'?'PUT':'POST',form==='rename'?{name,expected_version:cycle!.version}:{name,request_id:createId});setName('');setForm(null);applied(result.id);}
    },form==='copy'?'已生成周期复制预览':'周期已保存',undefined,form!=='copy');}}><label>{form==='rename'?'修改名称':form==='copy'?'新周期名称（复制配置）':'新周期名称'}<input aria-label="周期名称" placeholder="填写实际的 25 人副本名" required maxLength={100} value={name} disabled={disabled} onChange={e=>setName(e.target.value)}/></label>{cycle && <button type="button" disabled={disabled} onClick={()=>{setForm(null);setCopyPreview(null);}}>取消</button>}<button className="primary" disabled={disabled}>{form==='rename'?'保存名称':form==='copy'?'预览复制':'创建周期'}</button></form>}
    {copyPreview && <CyclePreviewPanel cycleId={cycleId} preview={copyPreview} run={run} pending={pending} cancel={()=>setCopyPreview(null)} applied={applied}/>}
    {config && !copyPreview && <div hidden={!!form}>
      {cycle?.copied_from_id && <p className="hint">复制自：{data.workspace.cycles.find(c=>c.id===cycle.copied_from_id)?.name ?? '历史周期'}。旧装备仍使用原所属周期。</p>}
      <div><CycleDataEditor key={`${cycleId}:${editorEpoch}`} data={config} run={run} pending={disabled} applied={applied} onDirty={setDirty}/></div>
    </div>}
  </>;
}
