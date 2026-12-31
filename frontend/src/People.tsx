import {confirmRisk} from './Modal'
import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { api, optionalInteger } from './api';
import type { Account, Character, Data, Run } from './types';
import { requestId } from './requestId';

export function People({ data, run, selectAccount, onDirty, targetDirty, addCharacter }: { data: Data; run: Run; selectAccount: (id: string) => Promise<void>; onDirty: (dirty: boolean) => void; targetDirty:boolean; addCharacter: boolean }) {
  const [formOpen, setFormOpen] = useState(addCharacter || data.workspace.accounts.length === 0);
  const [kind, setKind] = useState<'account' | 'character'>(addCharacter ? 'character' : 'account');
  const [entity, setEntity] = useState<Account | Character | null>(null);
  const [name, setName] = useState('');
  const nextOrder = (items: (Account | Character)[]) => String(Math.min(100000, Math.max(-1, ...items.map(item => item.sort_order)) + 1));
  const [sort, setSort] = useState(() => addCharacter ? nextOrder(data.characters) : '0');
  const [initial, setInitial] = useState({ name: '', sort });
  const [operationId, setOperationId] = useState(requestId);
  const [latest, setLatest] = useState<Account | Character | null>(null);
  const [owner,setOwner] = useState(data.accountId);
  const [continueFor, setContinueFor] = useState('');
  const focusId=useRef('');
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!formOpen) return;
    const frame = requestAnimationFrame(() => nameInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [formOpen, kind, entity, operationId]);
  const dirty = formOpen && (name !== initial.name || sort !== initial.sort);
  useLayoutEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  const discard = (switching=false, warning='') => {
    const losses = [dirty && '未保存的名称或排序', switching && targetDirty && '未应用的目标品级'].filter(Boolean);
    const message = [warning, losses.length && '继续将丢弃'+losses.join('和')+'。确定继续？'].filter(Boolean).join('\n');
    return !message || window.confirm(message);
  };
  useLayoutEffect(()=>{
    if (continueFor && continueFor===data.accountId) {
      const next=nextOrder(data.characters);
      setContinueFor(''); setOwner(data.accountId); setKind('character'); setEntity(null);
      setName(''); setSort(next); setInitial({name:'',sort:next}); setLatest(null);
      setOperationId(requestId()); setFormOpen(true);
    } else if(owner!==data.accountId) {
      setFormOpen(false); setContinueFor(''); setOwner(data.accountId);
    }
  },[data.accountId,data.characters,continueFor,owner]);
  function edit(nextKind: 'account' | 'character', value: Account | Character | null) {
    if (formOpen && kind===nextKind && entity===value) {nameInput.current?.focus();return}
    if (!discard()) return;
    const items = nextKind === 'account' ? data.workspace.accounts : data.characters;
    const next = { name: value?.name ?? '', sort: value ? String(value.sort_order) : nextOrder(items) };
    setOwner(data.accountId); setKind(nextKind); setEntity(value); setName(next.name); setSort(next.sort); setInitial(next); setFormOpen(true);
    setOperationId(requestId()); setLatest(null);
  }
  async function switchAccount(id: string) {
    if (id === data.accountId || !discard(true)) return;
    if (await run(() => selectAccount(id), '', undefined, false)) setFormOpen(false);
  }
  function archive(value: Account | Character, target: 'account' | 'character') {
    if (!discard(value.id===data.accountId,value.archived?'':(target === 'account' ? `归档「${display(value)}」？角色、装备和仓库会保留，可恢复。` : `归档角色「${display(value)}」？将从装备表隐藏，装备和养成记录会保留，可在“已归档角色”中恢复。`))) return;
    const path = target === 'account' ? `/accounts/${value.id}` : `/accounts/${data.accountId}/characters/${value.id}`;
    void run(async () => { await api(path, 'PATCH', { request_id: requestId(), expected_version: value.version, archived: !value.archived }); setFormOpen(false); }, value.archived ? '已恢复' : target === 'account' ? '已归档账号' : '已归档角色，记录已保留');
  }
  async function removeEmpty(value: Account | Character, target: 'account' | 'character') {
    if (!await confirmRisk(`永久删除误建空${target === 'account' ? '账号' : '角色'}「${display(value)}」？有业务或不完整历史的记录会被拒绝，可改用归档。删除后不可撤销。${dirty?"未保存的名称或排序会丢弃。":""}${targetDirty&&value.id===data.accountId?"未应用目标会丢弃。":""}`)) return;
    const path = target === 'account' ? `/accounts/${value.id}` : `/accounts/${data.accountId}/characters/${value.id}`;
    void run(async () => {await api(`${path}?expected_version=${value.version}`, 'DELETE', { request_id: requestId() });setFormOpen(false);setOperationId(requestId())}, '空记录已删除');
  }
  const accounts = data.workspace.accounts.filter(a => !a.archived);
  const archivedAccounts = data.workspace.accounts.filter(a => a.archived);
  const characters = data.characters.filter(c => !c.archived);
  const removed = data.characters.filter(c => c.archived);
  const accountRow = (a: Account) => <div className="entity-row" data-current={a.id===data.accountId} key={a.id}><button className="select-account" aria-pressed={a.id===data.accountId} disabled={a.archived} onClick={()=>void switchAccount(a.id)}>{a.name}{a.id===data.accountId&&<small>当前账号</small>}<small aria-hidden="true">{a.role_count??0} 人{!!a.archived_count&&' · 归档 '+a.archived_count}</small></button>
    <button onClick={() => edit('account', a)}>编辑</button>
    <details data-actions><summary aria-label={a.name+" 更多"}>更多</summary><button onClick={() => archive(a, 'account')}>{a.archived ? '恢复' : '归档'}</button>{!a.can_delete
    ?<small>存在角色、非默认设置或业务历史，仅支持归档和恢复</small>
    :<button className="danger" onClick={()=>removeEmpty(a, 'account')}>删除空账号</button>}</details></div>;
  function display(value: Account | Character) {
    if('target_grade' in value)return value.name
    const active=data.matrix?.characters.find(c=>c.id===value.id);
    if(active)return active.name;
    const same=data.characters.filter(c=>c.name===value.name);
    return same.length>1&&same.some(c=>c.id===value.id)?value.name+'（归档 '+(same.findIndex(c=>c.id===value.id)+1)+'）':value.name;
  }
  const characterRow = (c: Character) => <div className="entity-row" key={c.id} data-person={c.id} tabIndex={-1}><span>{display(c)}</span><button onClick={() => edit('character', c)}>编辑</button><details data-actions><summary aria-label={display(c)+" 更多"}>更多</summary><button onClick={() => archive(c, 'character')}>{c.archived ? '恢复角色' : '归档角色'}</button>{!c.history_complete||c.raid_10||c.raid_25pt||c.raid_25yx||(c.raid_extra&&c.raid_extra!=='[]')||data.matrix?.characters.some(x=>x.id===c.id&&x.imported)
    ?<small>{!c.history_complete?'历史不完整':data.matrix?.characters.some(x=>x.id===c.id&&x.imported)?'已有装备':'已有副本进度'}，仅支持归档和恢复</small>
    :<button className="danger" onClick={()=>removeEmpty(c, 'character')}>删除空角色</button>}</details></div>;
  const form = formOpen && <form className="subform" data-create-role={kind==='character'&&!entity} onSubmit={e => { e.preventDefault();
      if(!name.trim()||owner!==data.accountId)return;
      const creatingAccount=kind==='account'&&!entity;
      if(creatingAccount && targetDirty && !confirm('目标品级尚未应用，放弃修改并创建、切换账号？'))return;
      const again=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='continue';
      void run(async () => {
      const path = kind === 'account' ? '/accounts' : `/accounts/${owner}/characters`;
      const saved = await api<Account | Character>(entity ? `${path}/${entity.id}` : path, entity ? 'PATCH' : 'POST', entity
        ? { request_id: operationId, name, sort_order: optionalInteger(sort) ?? 0, expected_version: entity.version }
        : { request_id: operationId, name, sort_order: optionalInteger(sort) ?? 0 });
      setFormOpen(false);
      if (creatingAccount) {
        try { await selectAccount(saved.id); }
        catch { throw new Error('账号已创建，刷新失败，请刷新核对，勿重复创建') }
        setContinueFor(saved.id);
      }
      if (kind === 'character') focusId.current=saved.id;
    },'已保存',()=>{
      const id=focusId.current; focusId.current=''
      if(again){setContinueFor(owner);return}
      if(id)requestAnimationFrame(()=>document.querySelector<HTMLElement>('[data-person="'+CSS.escape(id)+'"]')?.focus())
    }, !creatingAccount); }}>
      <h3>{entity ? '编辑' : '添加'}{kind === 'account' ? '账号' : '角色'}{entity&&' · '+entity.name}</h3>
      {entity && <button type="button" onClick={() => void run(async () => {
        const values = kind === 'account' ? (await api<{accounts: Account[]}>('/workspace')).accounts : await api<Character[]>(`/accounts/${data.accountId}/characters`);
        const found = values.find(value => value.id === entity.id);
        if (!found) throw new Error('记录已删除，输入仍保留，请核对后退出');
        setLatest(found);
      }, '', undefined, false)}>读取最新管理记录</button>}
      {latest && <p className="replacement-note">最新：{latest.name}，排序 {latest.sort_order}，{latest.archived ? '已归档' : '正常显示'}。输入仍保留。
        <button type="button" onClick={() => { setEntity(latest); setLatest(null); }}>保留输入并采用最新版本</button></p>}
      <label>名称<input ref={nameInput} aria-label="管理名称" required maxLength={100} value={name} onChange={e => setName(e.target.value)}/></label>
      <details className="optional-fields menu-disclosure"><summary>调整显示顺序</summary><label>排序数字（小的排在前面）<input aria-label="排序" type="number" required min="0" max="100000" value={sort} onChange={e => setSort(e.target.value)}/></label></details>
      <div className="dialog-actions"><button type="button" onClick={() => { if (discard()) setFormOpen(false); }}>取消</button><button className="primary" disabled={!name.trim() || owner!==data.accountId || kind==='character'&&!owner}>保存{kind === 'account' ? '账号' : '角色'}</button>
        {kind==='character'&&!entity&&<button type="submit" value="continue" disabled={!name.trim()}>保存并继续</button>}
      </div>
    </form>;
  return <div className="people-grid"><section>
    {accounts.length>1&&<label className="compact-account">管理账号<select value={data.accountId} onChange={e=>void switchAccount(e.target.value)}>
      {accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
    </select></label>}
    <div className="people-heading"><h3>游戏账号</h3>{!(formOpen&&kind==='account'&&!entity)&&<button onClick={() => edit('account', null)}>＋ 添加账号</button>}</div>
    {kind==='account'&&form}
    <div className="entity-list active-accounts">{accounts.map(accountRow)}</div>
    {archivedAccounts.length > 0 && <details className="menu-disclosure"><summary>已归档账号（{archivedAccounts.length}）</summary><div className="entity-list">{archivedAccounts.map(accountRow)}</div></details>}
    </section><section hidden={!data.accountId}>
    <div className="people-heading">
      <h3>当前账号角色{data.matrix && ` · ${data.matrix.account.name}`}</h3>
      {!(formOpen&&kind==='character'&&!entity)&&<button disabled={!data.accountId} onClick={() => edit('character', null)}>＋ 添加角色</button>}
    </div>
    {kind==='character'&&form}
    {!formOpen && characters.length === 0 && data.accountId && <p className="small-empty">这个账号还没有角色</p>}
    <div className="entity-list">{characters.map(characterRow)}</div>
    {removed.length > 0 && <details className="menu-disclosure"><summary>已归档角色（{removed.length}）</summary><p className="hint">装备和养成记录已保留，恢复后重新显示在装备表。</p><div className="entity-list">{removed.map(characterRow)}</div></details>}
  </section></div>;
}
