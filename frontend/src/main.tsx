import { requestId as newRequestId } from './requestId';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, optionalInteger } from './api';
import type { Cell, Character, DailyData, Data, InventoryItem, Matrix, RaidCD, RaidDifficulty, Run, Template, Workspace } from './types';
import { Modal } from './Modal';
import { EquipmentForm } from './EquipmentForm';
import { LatestEquipment } from './LatestEquipment';
import { BatchEquipmentEditor } from './BatchEquipmentEditor';
import { WarehouseBatchEditor } from './WarehouseBatchEditor';
import { InventoryWorkspace, quickTransferDrop, type InventoryDialog, type InventorySelection } from './InventoryWorkspace';
import { WarehouseEquip } from './WarehouseEquip';
import { choiceSummary } from './ChoicesFields';
import { compareEquipment, socketSummary } from './equipmentUtils';
import { DataManager } from './DataManager';
import { GrowthEditor } from './GrowthEditor';
import { CycleSettings } from './CycleSettings';
import { People } from './People';
import { RecoveryNotice, RunContext } from './RecoveryNotice';
import './style.css';

type Editing = { character: Character; slot: string; slotName: string; cell: Cell; improvements?: boolean };
type Panel = 'people' | 'add-character' | 'sources' | 'data' | null;
const raidChecks = [['10', '10人'], ['25pt', '25pt'], ['25yx', '25yx']] as const;
const stockColumns = [['drops', '团本掉落', '记录掉落'], ['warehouse', '共享仓库', '添加库存']] as const;

function indexStock(items: InventoryItem[] = []) {
  const byType = new Map<string, InventoryItem[]>();
  for (const item of items) {
    const type = item.equipment.equipment_type;
    const group = byType.get(type);
    if (group) group.push(item);
    else byType.set(type, [item]);
  }
  for (const group of byType.values()) {
    group.sort((a, b) => compareEquipment(b.equipment, a.equipment) || a.id.localeCompare(b.id));
  }
  return byType;
}

function warehouseGroups(items: InventoryItem[] = []) {
  const groups = new Map<number | null, InventoryItem[]>();
  for (const item of items) {
    const grade = item.equipment.actual_grade ?? null;
    const group = groups.get(grade) ?? [];
    group.push(item);
    groups.set(grade, group);
  }
  return [...groups].sort(([a], [b]) => (b ?? -1) - (a ?? -1)).map(([grade, entries]) => {
    const byType = indexStock(entries);
    return { grade, byType, width: Math.max(...[...byType.values()].map(group => group.length)) };
  });
}

function rememberedAccount(): string {
  try { return window.localStorage.getItem('jx3-selected-account') ?? ''; } catch { return ''; }
}

function improves(cell: Cell, item: InventoryItem, mode: Matrix['account']['comparison_mode']) {
  return cell.status !== 'met' && cell.status !== 'unset' && item.quantity > 0 &&
    (!cell.equipment || compareEquipment(item.equipment, cell.equipment, mode) > 0);
}

type Progress = Pick<Character, 'id' | 'raid_version' | `raid_${RaidDifficulty}`>;
type ProgressResult = { raid_cd: RaidCD; characters: Progress[] };

function mergeProgress(previous: Data | null, accountId: string, result: ProgressResult) {
  if (!previous?.matrix || previous.accountId !== accountId) return previous;
  const progress = new Map(result.characters.map(c => [c.id, c]));
  const update = (character: Character) => {
    const next = progress.get(character.id);
    if (!next || (next.raid_version === character.raid_version &&
      raidChecks.every(([key]) => next[`raid_${key}`] === character[`raid_${key}`]))) return character;
    return { ...character, ...next };
  };
  const characters = previous.characters.map(update);
  if (characters.every((c, i) => c === previous.characters[i]) &&
      JSON.stringify(previous.workspace.raid_cd) === JSON.stringify(result.raid_cd)) return previous;
  return { ...previous, workspace: { ...previous.workspace, raid_cd: result.raid_cd }, characters,
    matrix: { ...previous.matrix, characters: previous.matrix.characters.map(update) } };
}

import { setOperationContext } from './api';
import { characterLabels } from './wishlist';
import type { Gap } from './types';

function labelMatrix(data: Data) {
  if (data.matrix) {
    const labels = characterLabels(data);
    data.matrix.characters = data.matrix.characters.map((c, i) => ({ ...c, name: labels[i].name }));
  }
  setOperationContext(data);
  return data;
}

function App() {
  const [progressError, setProgressError] = useState('');
  const [snapshotError, setSnapshotError] = useState('');
  const [invalidDraft, setInvalidDraft] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [peopleDirty, setPeopleDirty] = useState(false);
  const [cycleDirty, setCycleDirty] = useState(false);
  const [growthCharacter, setGrowthCharacter] = useState<Character | null>(null);
  const [growthDirty, setGrowthDirty] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [equipmentDirty, setEquipmentDirty] = useState(false);
  const [directImport,setDirectImport]=useState(false);
  const [batchCharacter, setBatchCharacter] = useState<Character | null>(null);
  const [batchWarehouse, setBatchWarehouse] = useState<Data | null>(null);
  const [batchDirty, setBatchDirty] = useState(false);
  const [targetDraft, setTargetDraft] = useState<{ accountId: string; value: string; grade: number | null; version: number } | null>(null);
  const [lastEquipment, setLastEquipment] = useState<Template | null>(null);
  const [gapsOnly, setGapsOnly] = useState(false);
  const [showImprovements, setShowImprovements] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const panel = scrollRef.current;
    if (!panel) return;
    const observer = new ResizeObserver(() => setOverflow(panel.scrollWidth > panel.clientWidth + 1));
    observer.observe(panel);
    observer.observe(panel.querySelector('table')!);
    return () => observer.disconnect();
  }, [data?.accountId]);
  function jumpTo(section: string) {
    const panel = scrollRef.current;
    const heading = panel?.querySelector<HTMLElement>(`[data-section="${section}"]`);
    if (panel) panel.scrollLeft = heading ? heading.offsetLeft - panel.querySelector('th')!.offsetWidth : 0;
  }
  const [inventorySelection, setInventorySelection] = useState<InventorySelection | null>(null);
  const [inventoryDialog, setInventoryDialog] = useState<InventoryDialog | null>(null);
  const warehouse = useMemo(() => warehouseGroups(data?.daily?.warehouse), [data?.daily?.warehouse]);
  const bestByType = useMemo(() => {
    const best = new Map<string, InventoryItem>();
    const mode = data?.matrix?.account.comparison_mode;
    for (const item of data?.daily?.warehouse ?? []) {
      const type = item.equipment.equipment_type;
      const current = best.get(type);
      if (item.quantity > 0 && (!current || compareEquipment(item.equipment, current.equipment, mode) > 0)) best.set(type, item);
    }
    return best;
  }, [data?.daily?.warehouse, data?.matrix?.account.comparison_mode]);
  const drops = useMemo(() => indexStock(data?.daily?.drops), [data?.daily?.drops]);
  const grades = useMemo(() => [...new Set([
    ...(data?.grades ?? []),
    ...(data?.templates.map(t => t.actual_grade) ?? []),
    ...(data?.daily?.warehouse.map(item => item.equipment.actual_grade) ?? []),
    ...(data?.daily?.drops.map(item => item.equipment.actual_grade) ?? []),
    ...Object.values(data?.matrix?.cells ?? {}).flatMap(cells => Object.values(cells).flatMap(cell => cell.equipment ? [cell.equipment.actual_grade] : [])),
  ].filter((v): v is number => v !== null))].sort((a, b) => a - b), [data?.grades, data?.templates, data?.daily, data?.matrix]);
  const loadVersion = useRef(0);
  const mutationVersion = useRef(0);
  const pendingRef = useRef(false);
  const selectedAccount = useRef('');

  const editorOpen = !!(editing || batchCharacter || growthCharacter || batchWarehouse || inventoryDialog);
  useEffect(() => {
    if (!editorOpen && invalidDraft) {
      setInvalidDraft(false);
      void load().catch(e => setError(e.message));
    }
  }, [editorOpen, invalidDraft]);

  async function load(accountId?: string) {
    const version = ++loadVersion.current;
    const workspace = await api<Workspace>('/workspace');
    const preferredAccount = accountId || selectedAccount.current || rememberedAccount();
    const activeAccount = workspace.accounts.find(a => a.id === preferredAccount && !a.archived) ?? workspace.accounts.find(a => !a.archived);
    const selectedCycle = workspace.active_cycle_id ?? '';
    const [matrix, grades, daily] = await Promise.all([
      activeAccount ? api<Matrix & { all_characters: Character[] }>(`/accounts/${activeAccount.id}/matrix?include_archived=true`) : Promise.resolve(null),
      api<number[]>('/grades'),
      activeAccount ? api<DailyData>(`/accounts/${activeAccount.id}/daily?include_gaps=false`) : Promise.resolve(null),
    ]);
    if (version !== loadVersion.current) return;
    const nextAccount = activeAccount?.id ?? '';
    const target = editing?.character ?? batchCharacter ?? growthCharacter;
    const targetId = target?.id ?? (inventoryDialog?.kind === 'equip' ? inventoryDialog.characterId : undefined);
    if (editorOpen && (nextAccount !== selectedAccount.current ||
        (targetId && !matrix?.characters.some(c => c.id === targetId)))) {
      setInvalidDraft(true);
      return;
    }
    setProgressError('');
    if (selectedAccount.current !== nextAccount) {
      setInventorySelection(null);
      setInventoryDialog(null);
    }
    selectedAccount.current = nextAccount;
    try { window.localStorage.setItem('jx3-selected-account', selectedAccount.current); } catch { /* Storage-disabled browsers still work without remembered selection. */ }
    setData(labelMatrix({ workspace, matrix, characters: matrix?.all_characters ?? [], grades, templates: [], daily, accountId: activeAccount?.id ?? '', cycleId: selectedCycle }));
    setTargetDraft(draft => draft?.accountId === activeAccount?.id ? draft : null);
  }

  useEffect(() => { load().catch(e => setError(e.message)); }, []);
  useEffect(() => {
    const accountId = data?.accountId ?? '';
    if (!accountId) return;
    let active = true;
    let reading = false;
    async function readProgress() {
      if (document.hidden || pendingRef.current || reading) return;
      reading = true;
      const version = loadVersion.current;
      const mutation = mutationVersion.current;
      const isCurrent = () => active && !pendingRef.current && selectedAccount.current === accountId &&
        version === loadVersion.current && mutation === mutationVersion.current;
      try {
        const result = await api<ProgressResult>(`/accounts/${accountId}/raid-progress`);
        if (!isCurrent()) return;
        setProgressError('');
        setData(previous => isCurrent() ? mergeProgress(previous, accountId, result) : previous);
      } catch (e) {
        if (isCurrent()) setProgressError(e instanceof Error ? e.message : '读取副本进度失败');
      } finally {
        reading = false;
      }
    }
    const timer = data?.workspace.raid_cd.enabled ? window.setInterval(readProgress, 15000) : undefined;
    document.addEventListener('visibilitychange', readProgress);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', readProgress);
    };
  }, [data?.workspace.raid_cd.enabled, data?.accountId]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!cycleDirty && !growthDirty && !peopleDirty && !equipmentDirty && !batchDirty) return;
    const protectDraft = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protectDraft);
    return () => window.removeEventListener('beforeunload', protectDraft);
  }, [cycleDirty,growthDirty,peopleDirty,equipmentDirty,batchDirty]);

  const run: Run = async (action, success = '已保存', close, reload = true) => {
    if (pendingRef.current || invalidDraft) return false;
    mutationVersion.current++;
    pendingRef.current = true;
    setPending(true); setError(''); setNotice('');
    let completed = false;
    try {
      await action();
      completed = true;
      if (reload) await load(selectedAccount.current);
      pendingRef.current = false;
      close?.(); setNotice(success);
      return true;
    } catch (e) {
      if (e instanceof ApiError && (e.refreshRequired || e.status === 409 || e.status === 404)) {
        try { await load(selectedAccount.current); } catch { /* The saved operation remains recoverable by an explicit refresh. */ }
      }
      const message = e instanceof Error ? e.message : '操作失败，请重试';
      if (completed && reload) {
        pendingRef.current = false;
        close?.();
      }
      setError(completed && reload ? `操作已提交，但页面刷新失败，请刷新核对：${message}` : message);
      return false;
    } finally { pendingRef.current = false; setPending(false); }
  };

  const refreshSnapshot = (gap?: Gap, item?: InventoryItem) => run(async () => {
    if (!data) throw new Error('请先选择账号');
    const id = data.accountId;
    const result = await api<{ workspace: Workspace; matrix: Matrix & { all_characters: Character[] }; daily: DailyData; grades: number[] }>(
      `/accounts/${id}/snapshot${gap ? '?gaps=true' : ''}`).catch(e => {
        setSnapshotError(e.message);
        throw e;
      });
    if (id !== selectedAccount.current || result.matrix.account.id !== id) throw new Error('账号已切换，请重新读取');
    setData(labelMatrix({ ...data, ...result, characters: result.matrix.all_characters, cycleId: result.workspace.active_cycle_id ?? '' }));
    setSnapshotError('');
    if (gap && item) {
      const next = result.daily.gaps.find(g => g.character_id === gap.character_id && g.slot === gap.slot);
      if (!next || next.expected_version !== gap.expected_version || next.target_grade !== gap.target_grade ||
          !next.candidate_ids.includes(item.id) || !result.daily.warehouse.some(w => w.id === item.id && w.version === item.version))
        throw new Error('候选、穿戴或库存已变化，请从最新缺口重新选择');
    }
  }, '', undefined, false);

  const refresh = () => run(() => load(data?.accountId), '已刷新', undefined, false);
  const peoplePanel = panel === 'people' || panel === 'add-character';
  const closePanel = () => { if (pendingRef.current) return; if (peoplePanel && peopleDirty && !window.confirm('账号或角色名称还没保存，关闭会丢弃。确定关闭？')) return; if (panel === 'sources' && cycleDirty && !window.confirm('有未保存的输入，关闭会丢弃。确定关闭？')) return; setPanel(null); setError(''); setCycleDirty(false); setPeopleDirty(false); };
  const closeGrowth = () => { if (pendingRef.current) return; if (growthDirty && !window.confirm('养成输入还没保存，关闭会丢弃。确定关闭？')) return; setGrowthCharacter(null); setGrowthDirty(false); setError(''); };
  const dismissEquipment = () => { setEditing(null); setEquipmentDirty(false); setError(''); };
  const dismissBatch = () => { setDirectImport(false); setBatchCharacter(null); setBatchWarehouse(null); setBatchDirty(false); setError(''); };
  const closeBatch = () => {
    if (pendingRef.current) return;
    if (batchDirty && !window.confirm('批量录入尚未保存，关闭会丢弃全部草稿。确定关闭？')) return;
    dismissBatch();
  };
  const closeEquipment = () => {
    if (pendingRef.current) return;
    if (equipmentDirty && !window.confirm('装备输入还没保存，关闭会丢弃。确定关闭？')) return;
    dismissEquipment();
  };

  async function setRaidCheck(character: Character, difficulty: RaidDifficulty, checked: boolean) {
    if (pendingRef.current) return;
    function showCheck(cleared: boolean, version = character.raid_version) {
      const update = (row: Character) => row.id === character.id ? { ...row, [`raid_${difficulty}`]: cleared, raid_version: version } : row;
      setData(previous => {
        if (!previous?.matrix || previous.accountId !== character.account_id) return previous;
        return { ...previous, characters: previous.characters.map(update), matrix: { ...previous.matrix, characters: previous.matrix.characters.map(update) } };
      });
    }
    showCheck(checked);
    await run(async () => {
      const base = `/accounts/${character.account_id}`;
      try {
        const result = await api<{cleared: boolean; raid_version: number}>(
          `${base}/characters/${character.id}/raid-checks/${difficulty}`,
          'PUT', { cleared: checked, expected_version: character.raid_version, period: data!.workspace.raid_cd[difficulty === '10' ? 'period_10' : 'period_25'] });
        showCheck(result.cleared, result.raid_version);
      } catch (error) {
        showCheck(character[`raid_${difficulty}`]);
        if (error instanceof ApiError && error.status === 404) throw error;
        try {
          const fresh = await api<ProgressResult>(base + '/raid-progress');
          if (!fresh.characters.some(c => c.id === character.id) || (error instanceof Error && error.message.includes('恢复账号'))) {
            await load(character.account_id);
          } else {
            setData(previous => mergeProgress(previous, character.account_id, fresh));
          }
        } catch {
          throw new Error('副本进度未能核实，请刷新后核对');
        }
        throw new Error(error instanceof Error ? error.message : '已读取最新副本进度，请核对');
      }
    }, '', undefined, false);
  }

  if (!data) return <main className="loading"><h1>剑网三 · 坦克装备簿</h1>{error ? <><p role="alert">{error}</p><button onClick={() => { setError(''); void refresh(); }}>重试连接</button></> : <p>正在打开装备簿…</p>}</main>;
  const { workspace, matrix, accountId, cycleId } = data;
  const account = matrix?.account;
  const draftWarning = invalidDraft ? <p role="alert" className="message error">原账号已归档、移除或角色已失效，已停止提交。请核对草稿后关闭窗口。</p> : null;
  const target = targetDraft?.accountId === accountId ? targetDraft.value : account?.target_grade?.toString() ?? '';
  const stockWidths = {
    warehouse: warehouse.reduce((sum, group) => sum + group.width, 1),
    drops: Math.max(1, ...[...drops.values()].map(items => items.length + 1)),
  };
  const dropTotal=data.daily?.drops.reduce((n,item)=>n+item.quantity,0)??0;
  const possible=account?.target_grade!=null&&showImprovements?matrix!.characters.filter(c=>
    workspace.slots.some(s=>{
      const best=bestByType.get(s.key.startsWith('ring')?'ring':s.key);
      return best&&improves(matrix!.cells[c.id][s.key],best,account.comparison_mode);
    })).length:null;
  const comparisonHelp = account?.target_grade == null ? '未设目标，暂不比较' : account.comparison_mode === 'grade' ? '仅比较真实品级' : '高于目标即达标；同品级需绿字达标，适用时还需体质孔';
  function openInventory(selection: InventorySelection) {
    setInventorySelection(selection);
    document.getElementById('inventory')?.scrollIntoView({ block: 'nearest' });
  }

  return <RunContext.Provider value={run}><main>
    <header className="masthead">
      <div className="app-heading"><h1><svg viewBox="0 0 32 36" aria-hidden="true"><path fill="currentColor" d="M16 1 31 6 29 23 16 35 3 23 1 6Z"/><path fill="none" stroke="white" strokeWidth="2" d="M16 6 26 9 25 21 16 29 7 21 6 9Z"/><path fill="white" d="M16 10 22 12 21 19 16 24Z"/></svg>坦克装备簿</h1>{notice && !panel && <span role="status" className="app-notice">{notice}</span>}</div>
      <div className="header-actions"><button onClick={refresh} disabled={pending}>刷新</button><button onClick={()=>{setError('');setPanel('data');}}>数据与备份</button><button onClick={() => setPanel('sources')}>装备周期</button><button onClick={() => setPanel('people')}>账号与角色</button></div>
    </header>
    {!panel && !editing && !growthCharacter && !batchCharacter && !inventoryDialog && <RecoveryNotice/>}
    {progressError && <p role="alert" className="message error">副本进度未更新 · {progressError}</p>}
    {workspace.raid_cd.clock_warning && <p role="alert" className="message error">服务时间异常，自动重置与进度修改已暂停，请核对服务器时钟。</p>}
    {error && !panel && !editing && <div role="alert" className="message error">{error}</div>}
    {account&&<section className="toolbar" aria-label="装备比较设置">
      <label>账号<select aria-label="游戏账号" value={accountId} disabled={pending} onChange={e => { const id = e.target.value;
        if(target!==(account.target_grade?.toString()??'')&&!window.confirm('目标品级尚未应用。放弃修改并切换账号？'))return;
        void run(() => load(id), '', undefined, false); }}>
        {!accountId && <option value="">请添加账号</option>}{workspace.accounts.filter(a => !a.archived).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
      {cycleId&&<label>周期<select aria-label="装备周期" value={cycleId} disabled={pending} onChange={e => { const id = e.target.value; void run(() => api('/workspace/active-cycle', 'PUT', { cycle_id: id }), '已切换周期'); }}>
        {!cycleId && <option value="">请创建周期</option>}{workspace.cycles.filter(c => !c.archived).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select></label>}
      <form className="target-form" onSubmit={e => { e.preventDefault(); if (account) void run(async () => {
        if (targetDraft && (targetDraft.grade !== account.target_grade || targetDraft.version !== account.version)
            && !window.confirm(`该账号设置已变化，最新目标为 ${account.target_grade ?? '未设置'}，仍要应用当前输入？`)) return;
        await api(`/accounts/${accountId}/preferences`, 'PATCH', { target_grade: optionalInteger(target), expected_target_grade: account.target_grade, expected_version: account.version });
        setTargetDraft(null);
      }, '已更新目标'); }}>
        <label>目标品级<input aria-label="目标真实品级" type="number" min="1" max="2147483647" step="1" list="configured-grades" placeholder="未设置" value={target} onKeyDown={e=>{if(e.key==='Escape')setTargetDraft(null)}} onChange={e => setTargetDraft({ accountId, value: e.target.value, grade: account!.target_grade, version: account!.version })} disabled={!account || pending}/></label>
        <datalist id="configured-grades">{grades.map(g => <option key={g} value={g}/>)}</datalist><button disabled={!account || pending || target === (account.target_grade?.toString() ?? '')}>应用</button>
        {target!==(account.target_grade?.toString()??'')&&<small role="status">未应用 · {account.target_grade?'当前按 '+account.target_grade+' 品':'当前未设置'} <button type="button" onClick={()=>setTargetDraft(null)}>还原</button></small>}
      </form>
      <label>比较模式<select aria-label="比较模式" value={account?.comparison_mode ?? 'strict'} disabled={!account || pending} onChange={e => { const mode = e.target.value; void run(() => api(`/accounts/${accountId}/preferences`, 'PATCH', { comparison_mode: mode, expected_comparison_mode: account?.comparison_mode, expected_version: account?.version }), ''); }}><option value="strict">严格达标</option><option value="grade">仅品级</option><option value="combined">综合达标</option></select></label>
    </section>}
    {!account ? <section className="empty"><h2>从第一个游戏账号开始</h2><p>添加账号和角色，再创建装备周期即可录入。体质数据可以以后再补。</p><button className="primary" onClick={() => setPanel('people')}>添加账号与角色</button></section> : <section className="matrix-section">
      <div className="section-heading"><h2>{account.name}<span>装备矩阵</span></h2>
        <div className="legend">{account.target_grade === null ? <span>{comparisonHelp}</span> : <>{account.comparison_mode === 'combined' ? <><span><i className="dot complete-dot"/>完全达标</span><span><i className="dot gap-dot"/>仅品级达标</span><span><i className="dot insufficient-dot"/>品级不足／空缺</span></> : <><span><i className="dot gap-dot"/>未达标／空缺</span><span><i className="dot met-dot"/>已达标</span></>}<details className="matrix-help"><summary>规则</summary><p>{comparisonHelp}。适用体质孔但缺孔时加「-」，绿字达标加「+」。</p></details></>}</div>
        <div className="matrix-controls">
          <label className="check"><input type="checkbox" checked={gapsOnly} onChange={e => setGapsOnly(e.target.checked)}/>弱化达标</label>
          <label className="check" title="箭头表示仓库有更好的配置，仍可能未达标"><input type="checkbox" aria-label="仓库可改善" disabled={account.target_grade === null} checked={showImprovements && account.target_grade !== null} onChange={e => setShowImprovements(e.target.checked)}/><b aria-hidden="true">↑</b>仓库可改善</label>
        </div>
        {overflow && <nav className="matrix-jumps" aria-label="矩阵定位">
          <button onClick={() => jumpTo('roles')}>角色列</button>
          <button onClick={() => jumpTo('drops')}>掉落列</button>
          <button onClick={() => jumpTo('warehouse')}>仓库列</button>
        </nav>}
      </div>
      {matrix!.characters.length === 0 && <div className="matrix-empty-roles"><span>这个账号还没有角色</span><button disabled={pending} onClick={() => setPanel('add-character')}>添加角色</button></div>}
      {!cycleId && matrix!.characters.length>0 && <p className="matrix-empty-roles hint">先创建周期，即可导入、穿戴、添加库存或记录掉落。<button disabled={pending} onClick={()=>setPanel("sources")}>创建装备周期</button></p>}
      <div className="matrix-scroll" ref={scrollRef} key={accountId} tabIndex={0} aria-label="可横向滚动的装备矩阵"><table className={`matrix mode-${account.comparison_mode} ${gapsOnly ? 'focus-gaps' : ''}`}>
        <thead><tr><th scope="col" rowSpan={2}>装备部位</th>{matrix!.characters.map(c => <th scope="col" rowSpan={2} key={c.id}>
          <div className="character-heading">
            <button className="growth-entry" title={c.name+" · "+(matrix!.growth[c.id]?.equipment_total == null ? '养成与体质 · 体质待完善' : '养成与体质')} disabled={pending} onClick={() => { setError(''); setGrowthCharacter(c); }} aria-label={`${c.name} 养成与体质`}>{c.name}</button>
            <button className="batch-entry" disabled={pending || !cycleId} onClick={() => { setError(''); setBatchCharacter(c); }} aria-label={`${c.name} 批量录入装备`}>批量</button>
            <button className="batch-entry import-entry" disabled={pending || !cycleId} title="导入茗伊配装码" aria-label={c.name+' 导入茗伊配装码'} onClick={()=>{setError('');setDirectImport(true);setBatchCharacter(c);}}>导入</button>
            <div className="role-meta">
              {account.target_grade!==null&&<span>缺 {Object.values(matrix!.cells[c.id]).filter(cell=>cell.status!=='met'&&cell.status!=='unset').length}</span>}
            <fieldset className="raid-checks" disabled={pending} aria-label={`${c.name} 副本完成记录`}>
              {raidChecks.map(([difficulty, label]) => <label className="check" key={difficulty}>
                <input type="checkbox" checked={c[`raid_${difficulty}`]} onChange={event => setRaidCheck(c, difficulty, event.target.checked)}/>{label}
              </label>)}
            </fieldset></div>
          </div>
          {matrix!.growth[c.id]?.equipment_total != null && <small>装备体质 {matrix!.growth[c.id].equipment_total}</small>}
        </th>)}{stockColumns.map(([key, label, addLabel]) => <th className="stock-column" data-section={key} scope="colgroup" rowSpan={key === 'drops' ? 2 : undefined} colSpan={stockWidths[key]} key={key}>
          <button className="stock-heading-button" disabled={pending} aria-controls="daily-panel" onClick={() => openInventory({ tab: key })}>{label}</button>
          {key==='drops'?<small className="stock-total">待处理 {dropTotal} 件</small>:possible!==null&&<small className="stock-total">可改善 {possible} 人</small>}
          <button className="stock-add" disabled={pending || !cycleId} onClick={() => { setError(''); setInventoryDialog({ kind: 'add', target: key, requestId: newRequestId() }); }}>{addLabel}</button>
          {key === 'warehouse' && <button className="stock-add" disabled={pending || !cycleId} onClick={() => { setError(''); setBatchWarehouse(data); }}>批量更改仓库</button>}
        </th>)}</tr><tr className="stock-grade-headings">
          {warehouse.map(group => <th className="stock-grade" scope="colgroup" colSpan={group.width} key={group.grade ?? 'unknown'}>{group.grade ?? '品级未知'}</th>)}
          <th className="stock-grade stock-new-column" scope="col">新增</th>
        </tr></thead>
        <tbody>{workspace.slots.map(slot => <tr key={slot.key}><th scope="row">{slot.name}</th>{matrix!.characters.map(c => {
          const cell = matrix!.cells[c.id][slot.key];
          const equipment = cell.equipment;
          const status = cell.status === 'met' ? (account.comparison_mode === 'combined' ? '完全达标' : '已达标') : cell.status === 'grade_met' ? '仅品级达标' : cell.status === 'unset' ? '目标待设置' : equipment ? (account.comparison_mode === 'combined' ? '品级不足' : '待提升') : '空缺';
          const detail = [equipment?.name, equipment && `${equipment.actual_grade} 品`, equipment && socketSummary(equipment), equipment && workspace.cycles.find(cycle=>cycle.id===equipment.cycle_origin_id)?.name, status, ...cell.reasons, equipment?.note].filter(Boolean).join('；');
          const best = bestByType.get(slot.key.startsWith('ring') ? 'ring' : slot.key);
          const better = showImprovements && best && improves(cell, best, account.comparison_mode);
          const edit = { character: c, slot: slot.key, slotName: slot.name, cell };
          return <td key={c.id} className={`cell-${cell.status}`}><div className="cell-actions"><button className="equipment-cell" disabled={pending} aria-label={`${c.name} ${slot.name}`} aria-description={detail} title={detail} onClick={() => setEditing(edit)}>
            <strong>{equipment ? cell.label : '＋'}</strong>
            {!better && cell.status === 'grade_met' && <span aria-hidden="true">△</span>}
            {!better && cell.status === 'gap' && <span aria-hidden="true">!</span>}
          </button>{better && <button className="upgrade" disabled={pending} title="查看可改善的库存，确认穿戴后才扣件" aria-label={`${c.name} ${slot.name} 查看可改善库存`} onClick={() => setEditing({ ...edit, improvements: true })}>
            <svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true"><path d="M7 14V2M2 7l5-5 5 5" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </button>}</div></td>;
        })}{stockColumns.flatMap(([key, label, addLabel]) => {
          if (slot.key === 'ring2') return [];
          const equipmentType = slot.key === 'ring1' ? 'ring' : slot.key;
          const dropItems = drops.get(equipmentType) ?? [];
          const columns = key === 'warehouse'
            ? [...warehouse.flatMap(group => Array.from({ length: group.width }, (_, index) => ({ item: group.byType.get(equipmentType)?.[index], grade: group.grade, start: index === 0, add: true, id: `${group.grade}-${index}` }))), { item: undefined, grade: null, start: false, add: true, id: 'new' }]
            : Array.from({ length: stockWidths.drops }, (_, index) => ({ item: dropItems[index], grade: null, start: index === 0, add: index === dropItems.length, id: index === stockWidths.drops - 1 && index > 0 ? 'new' : String(index) }));
          let number = 0;
          return columns.map(({ item, grade, start, add, id }) => {
            if (item) number++;
            return <td className={`stock-cell${key === 'warehouse' ? ' warehouse-cell' : ''}${start ? ' stock-grade-start' : ''}${id === 'new' ? ' stock-new-column' : ''}`} data-stock-grade={grade ?? undefined} key={`${key}-${id}`} rowSpan={slot.key === 'ring1' ? 2 : undefined}>{item ?
            <><button className="stock-entry" disabled={pending} aria-label={`${key==='warehouse'?'使用':'编辑'}${slot.name}${label}配置${number}`} title={`${item.equipment.name} · ${item.equipment.actual_grade} 品 · ${socketSummary(item.equipment)}`} aria-description={`${item.equipment.actual_grade} 品 · ${item.quantity} 件 · ${socketSummary(item.equipment)}`} onClick={() => {
              setError(''); setInventoryDialog(key==='warehouse'&&matrix!.characters.length?
                {kind:'equip',item,requestId:newRequestId()}:{kind:'edit',target:key,item,requestId:newRequestId()});
            }}>
              <span className="stock-main">{item.label}{(key==='warehouse'||item.quantity>1)&&' ×'+item.quantity}</span>
              {item.equipment.name&&<small className="stock-name">{item.equipment.name}</small>}
              {slot.key === 'ring1' && number === 1 && <small>两格通用</small>}
            </button>{key==='drops'&&item.quantity>1&&<button className="stock-quick" disabled={pending} aria-label={`入库1件${slot.name}掉落配置${number}`} onClick={()=>quickTransferDrop(item,run,undefined,1)}>入库1</button>}{key === 'drops' && <button className="stock-quick" disabled={pending} aria-label={`一键入库${slot.name}掉落配置${number}`} onClick={() => quickTransferDrop(item, run)}>{item.quantity===1?'入库':'全部'}</button>}</> :
            add ? <button className={`stock-entry${grade !== null ? ' stock-empty-grade' : ''}`} aria-label={`${slot.name}：${addLabel}${grade !== null ? ` ${grade} 品` : ''}`} disabled={pending || !cycleId} onClick={() => { setError(''); setInventoryDialog({ kind: 'add', target: key, equipmentType, grade: grade ?? undefined, requestId: newRequestId() }); }}><span aria-hidden="true">＋</span></button> : null}
          </td>;
          });
        })}</tr>)}</tbody>
      </table></div>
    </section>}
    {account && <InventoryWorkspace invalidDraft={invalidDraft} refresh={refreshSnapshot} snapshotError={snapshotError} key={accountId} data={data} run={run} pending={pending} error={error} selection={inventorySelection} setSelection={setInventorySelection} dialog={inventoryDialog} setDialog={setInventoryDialog}/> }
    <footer>数据保存在应用的 data 目录 · 无需游戏连接<span>v0.1.25</span></footer>
    {panel && <Modal title={peoplePanel ? '账号与角色' : panel === 'data' ? '数据与备份' : '装备周期'} close={closePanel} wide={panel === 'sources'} busy={pending}>
      {error && <p role="alert" className="message error">{error}</p>}
      <fieldset disabled={pending}>{peoplePanel ? <People data={data} run={run} selectAccount={load} onDirty={setPeopleDirty} addCharacter={panel === 'add-character'}/> : panel === 'data' ? <DataManager run={run} pending={pending} close={closePanel} replaced={()=>setLastEquipment(null)}/> : <CycleSettings data={data} run={run} pending={pending} onDirty={setCycleDirty}/>}</fieldset>
      {pending ? <p role="status">正在处理…</p> : notice && <p role="status" className="message success">{notice}</p>}
    </Modal>}
    {batchCharacter && <Modal title={`${batchCharacter.name} · 装备录入`} close={closeBatch} wide busy={pending}>
      {error && <p role="alert" className="message error">{error}</p>}
      {draftWarning}
      <BatchEquipmentEditor directImport={directImport} data={data} character={batchCharacter} run={run} pending={pending || invalidDraft} close={closeBatch} savedClose={dismissBatch} onDirty={setBatchDirty}/>
    </Modal>}
    {batchWarehouse && <Modal title={`${batchWarehouse.matrix?.account.name} · 批量更改仓库`} close={closeBatch} wide busy={pending}>
      {error && <p role="alert" className="message error">{error}</p>}
      {draftWarning}
      <WarehouseBatchEditor data={data} run={run} pending={pending || invalidDraft} close={closeBatch} savedClose={dismissBatch} onDirty={setBatchDirty}/>
    </Modal>}
    {growthCharacter && <Modal title={`${growthCharacter.name} · 养成与体质`} close={closeGrowth} wide busy={pending}>
      {error && <p role="alert" className="message error">{error}</p>}
      {draftWarning}
      <GrowthEditor accountId={accountId} characterId={growthCharacter.id} run={run} pending={pending || invalidDraft} onDirty={setGrowthDirty}/>
    </Modal>}
    {editing && <Modal title={`${editing.character.name} · ${editing.slotName}`} close={closeEquipment} busy={pending} compact>
      {error && <p role="alert" className="message error">{error}</p>}
      {draftWarning}
      <EquipmentEditor data={data} editing={editing} pending={pending || invalidDraft} run={run} close={closeEquipment} savedClose={dismissEquipment} onDirty={setEquipmentDirty} lastEquipment={lastEquipment} saved={setLastEquipment}/>
    </Modal>}
  </main></RunContext.Provider>;
}

function EquipmentEditor({ data, editing, pending, run, close, savedClose, onDirty, lastEquipment, saved }: { data: Data; editing: Editing; pending: boolean; run: Run; close: () => void; savedClose: () => void; onDirty: (dirty: boolean) => void; lastEquipment: Template | null; saved: (t: Template) => void }) {
  const [baseline, setBaseline] = useState(editing.cell);
  const type = editing.slot.startsWith('ring') ? 'ring' : editing.slot;
  const comparison = data.matrix!.account.comparison_mode;
  const available = data.daily!.warehouse.filter(item => item.equipment.equipment_type === type);
  const stock = editing.improvements ? available.filter(item => improves(baseline, item, comparison))
    .sort((a, b) => compareEquipment(b.equipment, a.equipment, comparison)) : available;
  const [mode, setMode] = useState<'record' | 'new' | 'warehouse'>(() => editing.improvements || (!baseline.equipment && stock.length > 0) ? 'warehouse' : 'record');
  const [selectedId, setSelectedId] = useState(stock[0]?.id ?? '');
  const [requestId, setRequestId] = useState(() => newRequestId());
  const dirty = useRef(false);
  const setDirty = React.useCallback((value: boolean) => { dirty.current = value; onDirty(value); }, [onDirty]);
  function changeMode(next: typeof mode) {
    if (next === mode) return;
    if (dirty.current && !window.confirm('切换录入方式会丢弃当前输入，确定继续？')) return;
    setDirty(false); setMode(next);
  }
  const path = `/accounts/${editing.character.account_id}/characters/${editing.character.id}/equipment/${editing.slot}`;
  const editingExisting = mode === 'record' && !!baseline.equipment;
  const selected = stock.find(item => item.id === selectedId);
  const form = <EquipmentForm key={mode} data={data} type={type} current={editingExisting ? baseline.equipment : null} initialChoices={editingExisting ? baseline.choices : null} allowCopy={!editingExisting} pending={pending} run={run} close={close} savedClose={savedClose} onDirty={setDirty} lastEquipment={lastEquipment}
    submitLabel={mode === 'new' ? '确认更换装备' : editingExisting ? '保存记录' : '保存装备'}
    description={mode === 'new' ? '录入新装备；旧装备不回库，附魔和五彩石不继承。' : baseline.equipment ? [baseline.label, ...baseline.reasons].join(' · ') : undefined}
    onSave={async (equipment, choices) => {
      await api(path, 'PUT', { request_id: requestId, expected_version: baseline.version, equipment, choices });
      saved({...equipment, id:'', short_label:String(equipment.actual_grade)});
    }}
    actions={editingExisting && <button type="button" className="danger" onClick={() => { if (window.confirm('清除此格当前装备？旧装备不进入仓库。')) void run(() => api(`${path}?expected_version=${baseline.version}`, 'DELETE', { request_id: newRequestId() }), '已清除穿戴', savedClose); }}>清除穿戴</button>}/>;
  return <>
    {mode !== 'warehouse' && <LatestEquipment accountId={editing.character.account_id} characterId={editing.character.id} slot={editing.slot} run={run} pending={pending} accept={setBaseline}/>}
    {(stock.length > 0 || baseline.equipment) && <div className="menu-tabs"><button type="button" disabled={pending} aria-pressed={mode === 'record'} onClick={() => changeMode('record')}>{baseline.equipment ? '编辑当前记录' : '手动录入'}</button>{baseline.equipment && <button type="button" disabled={pending} aria-pressed={mode === 'new'} onClick={() => changeMode('new')}>手动换装</button>}{stock.length > 0 && <button type="button" disabled={pending} aria-pressed={mode === 'warehouse'} onClick={() => changeMode('warehouse')}>从仓库穿戴（{stock.length} 种）</button>}</div>}
    {mode !== 'warehouse' ? form : <>
      {editing.improvements && <p className="hint">{stock.length ? '仅列出优于当前穿戴的库存，提升后仍可能未达标。' : '当前没有可改善的库存。'}</p>}
      {!selected && stock.length > 0 && <button disabled={pending} onClick={() => { setSelectedId(stock[0].id); setRequestId(newRequestId()); }}>选用最新候选</button>}
      {stock.length > 1 && <div className="warehouse-picker" role="radiogroup" aria-label="选择仓库装备">{stock.map(item => <label className={`warehouse-option ${item.id === selectedId ? 'selected' : ''}`} key={item.id}><input type="radio" name="warehouse-item" checked={selectedId === item.id} disabled={pending} onChange={() => { if (dirty.current && !window.confirm('更换仓库装备会丢弃本件附加配置输入，确定继续？')) return; setSelectedId(item.id); setRequestId(newRequestId()); }}/><span><strong>{item.label} · {item.quantity} 件</strong><small>{choiceSummary(item.choices, type === 'weapon')}</small></span></label>)}</div>}
      {selected && <WarehouseEquip key={selected.id} data={data} item={selected} requestId={requestId} initialCharacter={editing.character.id} initialSlot={editing.slot} fixedTarget targetInTitle run={run} pending={pending} close={close} savedClose={savedClose} onDirty={setDirty}/>}
    </>}
  </>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
