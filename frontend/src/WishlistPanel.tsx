import './wishlist.css';
import { useMemo, useRef, useState } from 'react';
import { availableSources } from './batchFields';
import { allocate, characterLabels, requirements, shareText, type Format, type Rule } from './wishlist';
import type { Data } from './types';

function readRules(key: string): Record<string, Rule> {
  try {
    const value: Record<string, Rule> = JSON.parse(localStorage.getItem(key) || '{}');
    return Object.fromEntries(Object.entries(value).filter(([, r]) =>
      typeof r?.source === 'string' && Number.isInteger(r.grade) &&
      typeof r.socket === 'boolean' && typeof r.green === 'boolean'));
  } catch { return {}; }
}

export function Wishlist({ data, refresh, pending, error }: {
  data: Data; refresh: () => Promise<boolean>; pending: boolean; error: string;
}) {
  const key = 'jx3-wishlist-1:' + data.accountId;
  const people = characterLabels(data);
  const sources = useMemo(() => availableSources(data), [data.sources, data.cycleId]);
  const cycles = new Map(data.workspace.cycles.map(c => [c.id, c.name]));
  const byId = new Map(sources.map(s => [s.id, s]));
  const initial = sources.find(s => s.actual_grade === data.matrix!.account.target_grade);
  const defaults = { source: initial?.id ?? '', grade: initial?.actual_grade ?? 0, socket: true, green: true };
  const [saved, setSaved] = useState(() => readRules(key));
  const [failed, setFailed] = useState(false);
  const [uniform, setUniform] = useState(defaults);
  const [ids, setIds] = useState(() => people.map(p => p.id));
  const [waive, setWaive] = useState(true);
  const [stock, setStock] = useState(true);
  const [drops, setDrops] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [format, setFormat] = useState<Format>('角色');
  const [short, setShort] = useState(false);
  const [notice, setNotice] = useState<{ text: string; message: string }>();
  const preview = useRef<HTMLTextAreaElement>(null);
  const rule = (id: string) => saved[id] ?? defaults;
  const valid = (r: Rule) => byId.get(r.source)?.actual_grade === r.grade;
  const selected = people.filter(p => ids.includes(p.id));
  const missing = selected.filter(p => !valid(rule(p.id)));
  const blocked = pending ? '正在更新…' : error || (!selected.length ? '请先选择角色' :
    !sources.length ? '请先在「周期与来源」添加或启用来源' :
    missing.length ? missing.map(p => p.name).join('、') + ' 请设置有效来源' : '');
  const { rules, needs } = useMemo(() => {
    const rules = Object.fromEntries(selected.filter(p => valid(rule(p.id))).map(p => [p.id, rule(p.id)]));
    return { rules, needs: requirements(data, rules, byId, waive) };
  }, [data.matrix, data.workspace, sources, ids, saved, waive]);
  const active = useMemo(() => needs.filter(n => !excluded.includes(n.id)), [needs, excluded]);
  const matches = useMemo(() => allocate(active, [
    ...(stock ? data.daily!.warehouse.map(item => ({ item, from:'仓库' })) : []),
    ...(drops ? data.daily!.drops.map(item => ({ item, from:'掉落' })) : []),
  ].filter(s => s.item.account_id === data.accountId), waive), [data.daily, data.accountId, active, stock, drops, waive]);
  const remaining = active.filter(n => !matches.has(n.id));
  const skipped = needs.length - active.length;
  const text = blocked ? '' : shareText(remaining, format, short, waive) ||
    (skipped ? '除手动排除的部位外，暂无其他需求' : '已选角色均已满足需求');

  function save(next: Record<string, Rule>) {
    setNotice(undefined);
    setSaved(next);
    try { localStorage.setItem(key, JSON.stringify(next)); setFailed(false); }
    catch { setFailed(true); }
  }
  function fields(name: string, r: Rule, update: (r: Rule) => void) {
    return <>
      <select aria-label={name + ' 最低来源'} value={valid(r) ? r.source : ''} onChange={e => {
        const s = byId.get(e.target.value);
        if (s) update({ ...r, source: s.id, grade: s.actual_grade });
      }}>
        <option disabled value="">{r.source ? '来源已变化，请重选' : '请选择来源'}</option>
        {sources.map(s => <option key={s.id} value={s.id}>{s.actual_grade} · {s.name} · {cycles.get(s.cycle_id)}</option>)}
      </select>
      <input aria-label={name + ' 体质孔'} type="checkbox" checked={r.socket} onChange={e => update({ ...r, socket:e.target.checked })}/>
      <input aria-label={name + ' 绿字'} type="checkbox" checked={r.green} onChange={e => update({ ...r, green:e.target.checked })}/>
    </>;
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ text, message:'已复制' });
    } catch {
      preview.current?.focus();
      preview.current?.select();
      setNotice({ text, message:'无法自动复制，请手动复制选中文字' });
    }
  }
  return <div className="wish" onChange={() => setNotice(undefined)}>
    <section>
      <div className="wish-bar">
        <button onClick={() => { setNotice(undefined); setIds(people.map(p => p.id)); }}>全选</button>
        <button onClick={() => { setNotice(undefined); setIds(people.filter(p => !ids.includes(p.id)).map(p => p.id)); }}>反选</button>
        <span>已选 {selected.length}/{people.length}</span>
        <button disabled={pending} onClick={() => { setNotice(undefined); void refresh(); }}>刷新装备</button>
      </div>
      <div className="wish-row wish-head"><span>角色</span><span>最低品级 · 来源</span><span>体质孔</span><span>绿字</span><span>还缺</span></div>
      {people.length > 1 && <div className="wish-row wish-all"><span>统一已选</span>{fields('统一', uniform, setUniform)}
        <button title="应用到已选角色" disabled={!valid(uniform) || !selected.length}
          onClick={() => save({ ...saved, ...Object.fromEntries(selected.map(p => [p.id, uniform])) })}>应用</button></div>}
      {people.map(({ id, name }) => <div key={id} className="wish-row" data-invalid={ids.includes(id) && !valid(rule(id))}>
        <div><label className="check"><input type="checkbox" checked={ids.includes(id)}
          onChange={e => setIds(e.target.checked ? [...ids,id] : ids.filter(x => x !== id))}/>{name}</label>{people.length > 1 && <button aria-label={`仅选此人 ${name}`} onClick={() => setIds([id])}>仅选此人</button>}</div>
        {fields(name, rule(id), r => save({ ...saved, [id]:r }))}
        <strong>{!blocked && rules[id] ? remaining.filter(n => n.character === id).length : '—'}</strong>
      </div>)}
      <div className="wish-bar wish-options">
        <label className="check"><input type="checkbox" checked={waive} onChange={e => setWaive(e.target.checked)}/>高品级免孔和绿字要求</label>
        <label className="check"><input type="checkbox" checked={stock} onChange={e => setStock(e.target.checked)}/>扣除仓库</label>
        <label className="check"><input type="checkbox" checked={drops} onChange={e => setDrops(e.target.checked)}/>扣除掉落</label>
      </div>
      <small>{failed ? '浏览器无法保存，标准仅本次有效。' : '标准记在当前浏览器和网址。'}抵扣仅模拟，不占用装备。</small>
    </section>
    <section>
      <div className="menu-tabs">{(['角色','部位','合并'] as const).map(f => <button key={f} aria-pressed={format === f}
        onClick={() => { setFormat(f); setNotice(undefined); }}>{f === '合并' ? '合并需求' : '按' + f}</button>)}
        <label className="check"><input type="checkbox" checked={short} onChange={e => setShort(e.target.checked)}/>精简</label>
      </div>
      {blocked ? <p role="status">{blocked}</p> : <>
        <div className="wish-bar"><strong>还缺 {remaining.length} 件</strong><span>已抵扣 {matches.size} · 已排除 {skipped}</span></div>
        <textarea readOnly ref={preview} rows={8} aria-label="待复制清单" value={text}/>
        <div className="wish-bar"><button className="primary" onClick={copy}>复制清单</button>
          <span role="status">{notice?.text === text && notice.message}</span></div>
      </>}
    </section>
    {!blocked && needs.length > 0 && <details><summary>核对抵扣与临时排除（取消勾选即排除）</summary>
      {selected.map(p => <div className="wish-bar" key={p.id}><b>{p.name}</b>
        {needs.filter(n => n.character === p.id).map(n => {
          const match = matches.get(n.id);
          return <label className="check" key={n.id}><input type="checkbox" checked={!excluded.includes(n.id)}
            onChange={e => setExcluded(e.target.checked ? excluded.filter(x => x !== n.id) : [...excluded,n.id])}/>
            {n.slot}{match && ' · ' + match.from + ' ' + match.item.label + ' ' + match.item.equipment.actual_grade}</label>;
        })}</div>)}
    </details>}
  </div>;
}
