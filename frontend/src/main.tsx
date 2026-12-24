import { version as buildVersion } from '../package.json';
import { requestId as newRequestId } from './requestId';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, optionalInteger } from './api';
import type { Cell, Character, DailyData, Data, InventoryItem, Matrix, RaidCD, RaidDifficulty, RaidEntry, Run, Template, Workspace } from './types';
import { Modal } from './Modal';
import { Header, Outfit } from './Outfit'


import { InventoryWorkspace, quickTransferDrop, type InventoryDialog, type InventorySelection } from './InventoryWorkspace';

import { choiceSummary } from './ChoicesFields';
import { compareEquipment, socketSummary } from './equipmentUtils';
import { DataManager } from './DataManager';

import { CycleSettings } from './CycleSettings';
import { People } from './People';
import { RecoveryNotice, RunContext } from './RecoveryNotice';
import { Wishlist } from './WishlistPanel';
import './style.css';
import './interface.css';

type Editing = { character: Character; slot: string; slotName: string; cell: Cell; improvements?: boolean };
type Panel = 'people' | 'add-character' | 'sources' | 'data' | null;
function original(key:string): key is RaidDifficulty {
  return key==='10' || key==='25pt' || key==='25yx';
}

function completed(c:Character, key:string) {
  return original(key) ? c[`raid_${key}`] : (JSON.parse(c.raid_extra ?? '[]') as string[]).includes(key);
}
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

type Progress = Pick<Character, 'id' | 'raid_version' | 'raid_extra' | `raid_${RaidDifficulty}`>;
type ProgressResult = { app_version?: string; raid_cd: RaidCD; characters: Progress[] };

function mergeProgress(previous: Data | null, accountId: string, result: ProgressResult) {
  if (!previous?.matrix || previous.accountId !== accountId) return previous;
  const progress = new Map(result.characters.map(c => [c.id, c]));
  const update = (character: Character) => {
    const next = progress.get(character.id);
    if (!next || (next.raid_version === character.raid_version &&
      next.raid_extra === character.raid_extra && next.raid_10 === character.raid_10 &&
      next.raid_25pt === character.raid_25pt && next.raid_25yx === character.raid_25yx)) return character;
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

function ComparisonCount({cells}: {cells: Record<string, Cell>}) {
  const rows = Object.values(cells);
  const unknown = rows.filter(c => c.status === 'unset').length;
  const gaps = rows.filter(c => c.status !== 'met' && c.status !== 'unset').length;
  return <span>{gaps || !unknown ? '缺 ' + gaps : ''}{unknown ? (gaps ? ' · ' : '') + '待判 ' + unknown : ''}</span>;
}

function App() {
  const [serviceVersion, setServiceVersion] = useState('');
  const versionRequest = useRef(0);
  function checkVersion(version?: string) {
    const id = ++versionRequest.current;
    if (version) { setServiceVersion(version); return; }
    // Empty workspace or older service without an embedded version.
    void fetch('/api/health', {cache:'no-store'}).then(r => r.ok ? r.json() : null).then(health => {
      if (id === versionRequest.current && health?.status === 'ok' && typeof health.version === 'string')
        setServiceVersion(health.version);
    }).catch(() => { /* Offline does not imply a version change. */ });
  }
  const [progressError, setProgressError] = useState('');
  const [snapshotError, setSnapshotError] = useState('');
  const [invalidDraft, setInvalidDraft] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [wishlistAccount,setWishlistAccount]=useState('')
  const [updatedRole,setUpdatedRole]=useState<Character|null>(null)
  const [panel, setPanel] = useState<Panel>(null);
  const [peopleDirty, setPeopleDirty] = useState(false);
  const [cycleDirty, setCycleDirty] = useState(false);
  const [growthCharacter, setGrowthCharacter] = useState<Character | null>(null);
  const [growthDirty, setGrowthDirty] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [equipmentDirty, setEquipmentDirty] = useState(false);
  const [batchCharacter, setBatchCharacter] = useState<Character | null>(null);
  const [batchDirty, setBatchDirty] = useState(false);
  const [targetDraft, setTargetDraft] = useState<{ accountId: string; value: string; grade: number | null; version: number } | null>(null);
  const [lastEquipment, setLastEquipment] = useState<Template | null>(null);
  const [gapsOnly, setGapsOnly] = useState(false);
  const [showImprovements, setShowImprovements] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const panel = scrollRef.current;
    if (!panel) return;
    const observer = new ResizeObserver(() => {
      setAvailable(panel.clientWidth);
      setOverflow(panel.scrollWidth > panel.clientWidth + 1);
    });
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

  const editorOpen = !!(editing || batchCharacter || growthCharacter || inventoryDialog);
  useEffect(() => {
    if (!editorOpen && invalidDraft) {
      setInvalidDraft(false);
      void load().catch(e => setError(e.message));
    }
  }, [editorOpen, invalidDraft]);

  async function load(accountId?: string) {
    const version = ++loadVersion.current;
    const workspace = await api<Workspace & {app_version?: string}>('/workspace');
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
    const targetId = target?.id;
    if (editorOpen && (nextAccount !== selectedAccount.current ||
        (targetId && !matrix?.characters.some(c => c.id === targetId)))) {
      setInvalidDraft(true);
      return;
    }
    setProgressError('');
    if (selectedAccount.current !== nextAccount) {
      setWishlistAccount('');setUpdatedRole(null);
      setInventorySelection(null);
      setInventoryDialog(null);
    }
    selectedAccount.current = nextAccount;
    try { window.localStorage.setItem('jx3-selected-account', selectedAccount.current); } catch { /* Storage-disabled browsers still work without remembered selection. */ }
    checkVersion(workspace.app_version);
    setData(labelMatrix({ workspace, matrix, characters: matrix?.all_characters ?? [], grades, templates: [], daily, accountId: activeAccount?.id ?? '', cycleId: selectedCycle }));
    setTargetDraft(draft => draft?.accountId === activeAccount?.id ? draft : null);
  }

  useEffect(() => { load().catch(e => setError(e.message)); }, []);
  useEffect(() => {
    const accountId = data?.accountId ?? '';
    if (!accountId) {
      const check = () => { if (!document.hidden) checkVersion(); };
      document.addEventListener('visibilitychange', check);
      return () => document.removeEventListener('visibilitychange', check);
    }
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
        checkVersion(result.app_version);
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
  const closeGrowth = () => { if (pendingRef.current) return; if (growthDirty && !window.confirm('补值还没保存，关闭会丢弃。确定关闭？')) return; setGrowthCharacter(null); setGrowthDirty(false); setError(''); };
  const dismissEquipment = () => { setEditing(null); setEquipmentDirty(false); setError(''); };
  const dismissBatch = () => {  setBatchCharacter(null);  setBatchDirty(false); setError(''); };
  const closeBatch = () => {
    if (pendingRef.current) return;
    if (batchDirty && !window.confirm('整套导入尚未保存，关闭会丢弃全部草稿。确定关闭？')) return;
    dismissBatch();
  };
  const closeEquipment = () => {
    if (pendingRef.current) return;
    if (equipmentDirty && !window.confirm('装备输入还没保存，关闭会丢弃。确定关闭？')) return;
    dismissEquipment();
  };

  async function setRaidCheck(character: Character, entry: RaidEntry, checked: boolean) {
    const difficulty=entry.key;
    if (pendingRef.current) return;
    function showCheck(cleared: boolean, version = character.raid_version) {
      const update = (row: Character) => {
        if (row.id !== character.id) return row;
        if (original(difficulty)) return {...row, [`raid_${difficulty}`]:cleared, raid_version:version};
        const keys=new Set<string>(JSON.parse(row.raid_extra ?? '[]'));
        if (cleared) keys.add(difficulty); else keys.delete(difficulty);
        return {...row, raid_extra:JSON.stringify([...keys].sort()), raid_version:version};
      };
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
          'PUT', { cleared: checked, expected_version: character.raid_version, period: entry.period });
        showCheck(result.cleared, result.raid_version);
      } catch (error) {
        showCheck(completed(character,difficulty));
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
  const visibleRaids = (workspace.raid_cd.entries ?? []).filter(entry=>entry.visible);
  const roles = matrix?.characters.length ?? 0;
  const stockCount = stockWidths.warehouse - 1;
  const dropCount = stockWidths.drops - 1;
  const dropWidth = dropCount ? dropCount * 238 + 48 : available >= 1500 ? 238 : 208;
  const minStock = stockCount ? stockCount * 148 + 52 : 172;
  const room = available - 76 - dropWidth;
  const roleWidth = Math.max(168, Math.floor((room - minStock) / Math.max(roles, 1)));
  const column = stockCount ? Math.min(380, roleWidth) : roleWidth;
  const stockWidth = Math.max(minStock, room - column * roles);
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
      <div className="app-heading"><h1><svg viewBox="0 0 32 36" aria-hidden="true"><path fill="currentColor" d="M16 1 31 6 29 23 16 35 3 23 1 6Z"/><path fill="none" stroke="white" strokeWidth="2" d="M16 6 26 9 25 21 16 29 7 21 6 9Z"/><path fill="white" d="M16 10 22 12 21 19 16 24Z"/></svg>坦克装备簿</h1>{serviceVersion && serviceVersion !== buildVersion && <span role="status" className="version-note">页面与服务版本不同，请保存草稿后刷新网页</span>}{notice && !panel && <span role="status" className="app-notice">{notice}{updatedRole&&notice.startsWith('整套已更新')&&matrix?.characters.some(x=>x.id===updatedRole.id)&&<button onClick={()=>setGrowthCharacter(updatedRole)}>查看详情 / 撤销</button>}</span>}</div>
      <div className="header-actions"><button onClick={refresh} disabled={pending}>刷新</button><button onClick={()=>{setError('');setNotice('');setPanel('data');}}>数据与备份</button><button onClick={() => {setNotice('');setError('');setPanel('sources')}}>设置</button><button onClick={() => {setNotice('');setError('');setPanel('people')}}>账号与角色</button></div>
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
      {cycleId&&<label>当前周期<select aria-label="装备周期" value={cycleId} disabled={pending} onChange={e => { const id = e.target.value; void run(() => api('/workspace/active-cycle', 'PUT', { cycle_id: id }), '已切换周期'); }}>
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
        <div className="legend">{account.target_grade === null ? <span>{comparisonHelp}</span> : <>{account.comparison_mode === 'combined' ? <><span><i className="dot complete-dot"/>完全达标</span><span><i className="dot gap-dot"/>仅品级达标</span><span><i className="dot insufficient-dot"/>品级不足／空缺</span></> : <><span><i className="dot gap-dot"/>未达标／空缺</span><span><i className="dot met-dot"/>已达标</span></>}<details className="matrix-help"><summary>规则</summary><p>{comparisonHelp}。适用体质孔但缺孔时加「-」，绿字达标加「+」。</p></details></>}</div>
        <div className="matrix-controls">
          <label className="check"><input type="checkbox" checked={gapsOnly} onChange={e => setGapsOnly(e.target.checked)}/>弱化达标</label>
          <label className="check" title="箭头表示仓库有更好的配置，仍可能未达标"><input type="checkbox" aria-label="仓库可改善" disabled={account.target_grade === null} checked={showImprovements && account.target_grade !== null} onChange={e => setShowImprovements(e.target.checked)}/><b aria-hidden="true">↑</b>仓库可改善</label>
        </div>
        <div className="daily-shortcuts"><button disabled={pending} aria-pressed={inventorySelection?.tab==='gaps'} onClick={()=>inventorySelection?.tab==='gaps'?setInventorySelection(null):openInventory({tab:'gaps'})}>缺口明细</button>
          <button className="primary" disabled={pending||!roles} onClick={async()=>{if(await refreshSnapshot())setWishlistAccount(accountId)}}>需求清单</button></div>
        {overflow && <nav className="matrix-jumps" aria-label="矩阵定位">
          <button onClick={() => jumpTo('roles')}>角色列</button>
          <button onClick={() => jumpTo('drops')}>掉落列</button>
          <button onClick={() => jumpTo('warehouse')}>仓库列</button>
        </nav>}
    </section>}
    {!account ? <section className="empty"><h2>从第一个游戏账号开始</h2><p>添加账号和角色，再创建装备周期即可录入。体质数据可以以后再补。</p><button className="primary" onClick={() => setPanel('people')}>添加账号与角色</button></section> : <section className="matrix-section">
      {matrix!.characters.length === 0 && <div className="matrix-empty-roles"><span>这个账号还没有角色</span><button disabled={pending} onClick={() => setPanel('add-character')}>添加角色</button></div>}
      {!cycleId && matrix!.characters.length>0 && <p className="matrix-empty-roles hint">先创建周期，即可导入茗伊码、添加库存或记录掉落。<button disabled={pending} onClick={()=>setPanel("sources")}>创建装备周期</button></p>}
      <div className="matrix-scroll" ref={scrollRef} key={accountId} tabIndex={0} aria-label="可横向滚动的装备矩阵"><table style={{width:76 + column * roles + dropWidth + stockWidth}} className={`matrix mode-${account.comparison_mode} ${gapsOnly ? 'focus-gaps' : ''}`}>
        <colgroup>
          <col style={{width:76}}/>
          {roles>0 && <col span={roles} style={{width:column}}/>}
          {dropCount>0 && <col span={dropCount} style={{width:238}}/>}
          <col style={{width:dropCount ? 48 : dropWidth}}/>
          {stockCount>0 && <col span={stockCount} style={{width:(stockWidth-52)/stockCount}}/>}
          <col style={{width:stockCount ? 52 : stockWidth}}/>
        </colgroup>
        <thead><tr><th scope="col" rowSpan={2}>装备部位</th>{matrix!.characters.map(c => <th scope="col" rowSpan={2} key={c.id} className="role-column"><div className="role-box">
          <div className="character-heading">
            <button className="growth-entry" title={c.name+" · "+(matrix!.growth[c.id]?.equipment_total == null ? '装备与体质 · 体质待完善' : '装备与体质')} disabled={pending} onClick={() => { setError(''); setGrowthCharacter(c); }} aria-label={`${c.name} 装备与体质`}>{c.name}</button>

            <div className="role-meta">

              {c.imported && account.target_grade!==null && <ComparisonCount cells={matrix!.cells[c.id]}/>}
            {visibleRaids.length>0 && <fieldset className="raid-checks" disabled={pending} aria-label={`${c.name} 副本完成记录`}>
              {visibleRaids.map(entry => <label className="check" key={entry.key} title={entry.name}>
                <input type="checkbox" checked={completed(c,entry.key)} onChange={event => setRaidCheck(c, entry, event.target.checked)}/><span>{entry.name}</span>
              </label>)}
            </fieldset>}</div>
            <button className="batch-entry import-entry" disabled={pending || !cycleId} title="导入茗伊配装码" aria-label={c.name+' 导入茗伊配装码'} onClick={()=>{setError('');setBatchCharacter(c);}}>{c.imported?'导入':'导入茗伊码'}</button>
          </div>
          {!c.imported && <small className="not-imported">尚未导入</small>}
          {c.imported && <Header summary={matrix!.growth[c.id] as never} open={()=>setGrowthCharacter(c)}/>}</div>
        </th>)}{stockColumns.map(([key, label, addLabel]) => <th className="stock-column" data-section={key} scope="colgroup" rowSpan={key === 'drops' ? 2 : undefined} colSpan={stockWidths[key]} key={key}>
          <button className="stock-heading-button" disabled={pending} aria-controls="daily-panel" onClick={() => openInventory({ tab: key })}>{label}</button>
          {key==='drops'?<small className="stock-total">待处理 {dropTotal} 件</small>:possible!==null&&<small className="stock-total">可改善 {possible} 人</small>}
          <button className="stock-add" disabled={pending || !cycleId} onClick={() => { setError(''); setInventoryDialog({ kind: 'add', target: key, requestId: newRequestId() }); }}>{addLabel}</button>

        </th>)}</tr><tr className="stock-grade-headings">
          {warehouse.map(group => <th className="stock-grade" scope="colgroup" colSpan={group.width} key={group.grade ?? 'unknown'}>{group.grade ?? '品级未知'}</th>)}
          <th className="stock-grade stock-new-column" scope="col">{stockCount?'新增':'暂无库存'}</th>
        </tr></thead>
        <tbody>{workspace.slots.map(slot => <tr key={slot.key}><th scope="row">{slot.name}</th>{matrix!.characters.map(c => {
          const cell = matrix!.cells[c.id][slot.key];
          const equipment = cell.equipment;
          const status = cell.status === 'met' ? (account.comparison_mode === 'combined' ? '完全达标' : '已达标') : cell.status === 'grade_met' ? '仅品级达标' : cell.status === 'unset' ? (cell.reasons.includes('待识别')?'待识别':'目标待设置') : equipment ? (account.comparison_mode === 'combined' ? '品级不足' : '待提升') : '空缺';
          const refine = equipment && cell.raw ? `精${cell.raw.nStrengthLevel}/${cell.raw.nMaxStrengthLevel}` : '';
          const detail = [equipment?.name, refine, equipment && (equipment.actual_grade==null?"品级待识别":`${equipment.actual_grade} 品`), equipment && socketSummary(equipment), equipment && workspace.cycles.find(cycle=>cycle.id===equipment.cycle_origin_id)?.name, status, ...cell.reasons, equipment?.note].filter(Boolean).join('；');
          const best = bestByType.get(slot.key.startsWith('ring') ? 'ring' : slot.key);
          const better = showImprovements && equipment?.actual_grade != null && best && improves(cell, best, account.comparison_mode);
          const edit = { character: c, slot: slot.key, slotName: slot.name, cell };
          return <td key={c.id} className={`cell-${cell.status}`}><div className="cell-actions"><button className="equipment-cell" disabled={pending||(!equipment&&!cycleId)} aria-label={`${c.name} ${slot.name}`} aria-description={detail} title={detail} onClick={() => equipment?setEditing(edit):cycleId&&setBatchCharacter(c)}>
            <strong>{equipment ? equipment.actual_grade==null?'待识别':cell.label : c.imported?'空位':'—'}</strong>
            {equipment?.name && <span className="gear-name">{equipment.name}</span>}
            {equipment&&cell.status!=='met'&&account.target_grade!=null&&<small className="cell-reason">{cell.reasons.map(x=>x.replace('同品级缺体质孔','缺孔').replace('同品级绿字未达标','绿字未达标')).join('、')}</small>}
            {refine && <span className="gear-refine">{refine}</span>}
            {!better && cell.status === 'grade_met' && <span aria-hidden="true">△</span>}
            {!better && cell.status === 'gap' && <span aria-hidden="true">!</span>}
          </button>{better && <button className="upgrade" disabled={pending} title="查看可改善的库存 · 仅备忘" aria-label={`${c.name} ${slot.name} 查看可改善库存`} onClick={() => openInventory({tab:'gaps'})}>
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
            <div className="stock-actions"><button className="stock-entry" disabled={pending} aria-label={`${'编辑'}${slot.name}${label}配置${number}`} title={`${item.equipment.name} · ${item.equipment.actual_grade} 品 · ${socketSummary(item.equipment)}`} aria-description={`${item.equipment.actual_grade} 品 · ${item.quantity} 件 · ${socketSummary(item.equipment)}`} onClick={() => {
              setError(''); setInventoryDialog(
                {kind:'edit',target:key,item,requestId:newRequestId()});
            }}>
              <span className="stock-main">{item.label}{(key==='warehouse'||item.quantity>1)&&' ×'+item.quantity}</span>
              {item.equipment.name&&<small className="stock-name">{item.equipment.name}</small>}
              {slot.key === 'ring1' && number === 1 && <small>两格通用</small>}
            </button>{key==='drops'&&item.quantity>1&&<button className="stock-quick" disabled={pending} aria-label={`入库1件${slot.name}掉落配置${number}`} onClick={()=>quickTransferDrop(item,run,undefined,1)}>入库 1 件</button>}{key === 'drops' && <button className="stock-quick" disabled={pending} aria-label={`一键入库${slot.name}掉落配置${number}`} onClick={() => quickTransferDrop(item, run)}>{item.quantity===1?'入库':'全部入库'}</button>}</div> :
            add ? <button className={`stock-entry${grade !== null ? ' stock-empty-grade' : ''}`} aria-label={`${slot.name}：${addLabel}${grade !== null ? ` ${grade} 品` : ''}`} disabled={pending || !cycleId} onClick={() => { setError(''); setInventoryDialog({ kind: 'add', target: key, equipmentType, grade: grade ?? undefined, requestId: newRequestId() }); }}><span aria-hidden="true">＋</span></button> : null}
          </td>;
          });
        })}</tr>)}</tbody>
      </table></div>
    </section>}
    {account && wishlistAccount===accountId&&<Modal title="装备需求清单" wide busy={pending} close={()=>setWishlistAccount('')}>
       <Wishlist data={data} refresh={refreshSnapshot} pending={pending} error={snapshotError}/>
    </Modal>}
    {account && <InventoryWorkspace invalidDraft={invalidDraft} key={accountId} data={data} run={run} pending={pending} error={error} selection={inventorySelection} setSelection={setInventorySelection} dialog={inventoryDialog} setDialog={setInventoryDialog}/> }
    <footer>数据保存在应用的 data 目录 · 无需游戏连接<span>v{buildVersion}</span></footer>
    {panel && <Modal title={peoplePanel ? '账号与角色' : panel === 'data' ? '数据与备份' : '设置'} close={closePanel} wide={panel === 'sources'} busy={pending}>
      {error && <p role="alert" className="message error">{error}</p>}
      <fieldset disabled={pending}>{peoplePanel ? <People data={data} run={run} selectAccount={load} onDirty={setPeopleDirty} addCharacter={panel === 'add-character'}/> : panel === 'data' ? <DataManager run={run} pending={pending} close={closePanel} replaced={()=>setLastEquipment(null)}/> : <CycleSettings clearNotice={()=>setNotice('')} data={data} run={run} pending={pending} onDirty={setCycleDirty}/>}</fieldset>
      {pending ? <p role="status">正在处理…</p> : notice && <p role="status" className="message success">{notice}</p>}
    </Modal>}
    {batchCharacter && <Modal title={`${batchCharacter.name} · 整套导入`} close={closeBatch} wide busy={pending}>
      {error && <p role="alert" className="message error">{error}</p>}
      {draftWarning}
      <Outfit data={data} character={batchCharacter} run={run} pending={pending||invalidDraft} mode="import" cancel={closeBatch} close={()=>{setUpdatedRole(batchCharacter);dismissBatch()}} dirty={setBatchDirty}/>
    </Modal>}
    {growthCharacter && <Modal title={`${growthCharacter.name} · 装备与体质`} close={closeGrowth} wide busy={pending}>
      {error && <p role="alert" className="message error">{error}</p>}
      {draftWarning}
      <Outfit data={data} character={growthCharacter} run={run} pending={pending||invalidDraft} mode="detail" close={()=>{setGrowthCharacter(null);setGrowthDirty(false)}} dirty={setGrowthDirty}/>
    </Modal>}
    {editing && <Modal title={`${editing.character.name} · ${editing.slotName}`} close={closeEquipment} busy={pending} wide>
      {error && <p role="alert" className="message error">{error}</p>}
      {draftWarning}
      <Outfit data={data} character={editing.character} run={run} pending={pending||invalidDraft} mode={editing.slot} close={dismissEquipment} dirty={setEquipmentDirty}/>
    </Modal>}
  </main></RunContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
