import './wishlist.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { allocate, characterLabels, requirements, shareText, type Format, type Rule } from './wishlist';
import type { Data } from './types';

function readRules(key: string): Record<string, Rule> {
  try {
    const value: Record<string, Rule> = JSON.parse(localStorage.getItem(key) || '{}');
    return Object.fromEntries(Object.entries(value).filter(([, r]) =>
      Number.isInteger(r?.grade) && r.grade>0 && r.grade<=2147483647 &&
      typeof r.socket === 'boolean' && typeof r.green === 'boolean'));
  } catch { return {}; }
}

export function Wishlist({ data, refresh, pending, error }: {
  data: Data; refresh: () => Promise<boolean>; pending: boolean; error: string;
}) {
  const key = 'jx3-wishlist-1:' + data.accountId;
  const people = characterLabels(data);
  const defaults = {grade:data.matrix!.account.target_grade ?? 0,socket:true,green:true};
  const [saved, setSaved] = useState(() => readRules(key));
  const [failed, setFailed] = useState(false);
  const [uniform, setUniform] = useState(defaults);
  const [ids, setIds] = useState(() => people.filter(p=>p.imported).map(p => p.id));
  useEffect(()=>{
    const active=new Set(data.matrix!.characters.map(p=>p.id))
    setIds(old=>old.every(id=>active.has(id))?old:old.filter(id=>active.has(id)))
  },[data.matrix])
  const [waive, setWaive] = useState(true);
  const [stock, setStock] = useState(true);
  const [drops, setDrops] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [format, setFormat] = useState<Format>('角色');
  const [short, setShort] = useState(false);
  const [notice, setNotice] = useState<{ text: string; message: string }>();
  const preview = useRef<HTMLTextAreaElement>(null);
  const rule = (id: string) => saved[id] ?? defaults;
  const valid = (r:Rule) => Number.isInteger(r.grade) && r.grade>0 && r.grade<=2147483647;
  const selected = people.filter(p => ids.includes(p.id));
  const absent=selected.filter(p=>!p.imported).length
  const missing = selected.filter(p => p.imported&&!valid(rule(p.id)));
  const blocked = pending ? '正在更新…' : error || (!people.some(p=>p.imported)?'请先用茗伊码导入角色装备':!selected.length ? '请先选择角色' : absent===selected.length?'所选角色均未导入，请先导入装备':
    missing.length ? missing.map(p => p.name).join('、') + ' 请设置有效品级' : '');
  const { rules, needs, unknown } = useMemo(() => {
    const rules = Object.fromEntries(selected.filter(p => !p.imported||valid(rule(p.id))).map(p => [p.id, rule(p.id)]));
    const unknown:string[]=[];return { rules, needs: requirements(data, rules, waive, unknown), unknown };
  }, [data.matrix, data.workspace, data.cycleId, ids, saved, waive]);
  const active = useMemo(() => needs.filter(n => !excluded.includes(n.id)), [needs, excluded]);
  const matches = useMemo(() => allocate(active, [
    ...(stock ? data.daily!.warehouse.map(item => ({ item, from:'仓库' })) : []),
    ...(drops ? data.daily!.drops.map(item => ({ item, from:'掉落' })) : []),
  ].filter(s => s.item.account_id === data.accountId), waive), [data.daily, data.accountId, active, stock, drops, waive]);
  const remaining = active.filter(n => !matches.has(n.id));
  const skipped = needs.length - active.length;
  const notes = [unknown.length && '部分资料待核实，仅列出已确认缺口。',skipped && '已手动排除 '+skipped+' 件。',matches.size && '已模拟抵扣 '+matches.size+' 件。'].filter(Boolean);
  const empty = unknown.length?'暂无已确认缺口，仍有待核实项':matches.size?'模拟抵扣后暂无额外需求':skipped?'除手动排除的部位外，暂无其他需求':'已选角色均已满足需求';
  const text = blocked ? '' : [...notes,shareText(remaining, format, short, waive)||empty].join('\n');

  function resetRules(targets:string[]) {
    save(Object.fromEntries(Object.entries(saved).filter(([id])=>!targets.includes(id))));
  }
  function save(next: Record<string, Rule>) {
    setNotice(undefined);
    setSaved(next);
    try {
      const prior=readRules(key);
      const persist=Object.fromEntries(Object.entries(next).flatMap(([id,r])=>valid(r)?[[id,r]]:prior[id]?[[id,prior[id]]]:[]));
      localStorage.setItem(key, JSON.stringify(persist)); setFailed(false); }
    catch { setFailed(true); }
  }
  function fields(name: string, r: Rule, update: (r: Rule) => void) {
    return <>
      <input type="number" min="1" max="2147483647" aria-label={name+' 最低品级'} value={r.grade || ''} onChange={e=>update({...r,grade:Number(e.target.value)})}/>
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
        <button disabled={!ids.some(id=>saved[id])} onClick={()=>resetRules(ids)}>所选恢复默认</button><span>已选 {selected.length}/{people.length}</span>
        <button disabled={pending} onClick={() => { setNotice(undefined); void refresh(); }}>刷新装备</button>
      </div>
      <div className="wish-row wish-head"><span>角色</span><span>最低品级</span><span>体质孔</span><span>绿字</span><span>还缺</span></div>
      {people.length > 1 && <div className="wish-row wish-all"><span>统一 {selected.length} 人</span>{fields('统一', uniform, setUniform)}
        <button title="应用到已选角色" disabled={!valid(uniform) || !selected.length}
          onClick={() => save({ ...saved, ...Object.fromEntries(selected.map(p => [p.id, uniform])) })}>应用到 {selected.length} 人</button></div>}
      {people.map(({ id, name, imported }) => <div key={id} className="wish-row" data-invalid={ids.includes(id) && !valid(rule(id))}>
        <div><label className="check"><input type="checkbox" checked={ids.includes(id)}
          onChange={e => setIds(e.target.checked ? [...ids,id] : ids.filter(x => x !== id))}/>{name}</label><small>{!imported?'未导入':ids.includes(id)&&!valid(rule(id))?'请填写有效品级':saved[id]?'自定义':'跟随目标'}</small>{people.length > 1 && <button aria-label={`仅选此人 ${name}`} onClick={() => setIds([id])}>仅选此人</button>}{saved[id]&&<button aria-label={name+" 恢复默认"} onClick={()=>resetRules([id])}>恢复默认</button>}</div>
        {fields(name, rule(id), r => save({ ...saved, [id]:r }))}
        <strong>{!blocked && rules[id] ? remaining.filter(n => n.character === id).length || (unknown.some(x=>x.startsWith(name+'·')||x===name+'未导入')?'待核实':0) : '—'}</strong>
      </div>)}
      <div className="wish-bar wish-options">
        <label className="check"><input type="checkbox" checked={waive} onChange={e => setWaive(e.target.checked)}/>高品级免孔和绿字要求</label>
        <label className="check"><input type="checkbox" checked={stock} onChange={e => setStock(e.target.checked)}/>扣除仓库</label>
        <label className="check"><input type="checkbox" checked={drops} onChange={e => setDrops(e.target.checked)}/>扣除掉落</label>
      </div>
      <small>{failed ? '浏览器无法保存，标准仅本次有效。' : '有效标准保存在本浏览器，默认跟随账号目标并要求孔和绿字。'}抵扣仅模拟，不占用装备。</small>
    </section>
    <section>
      <div className="menu-tabs">{(['角色','部位','合并'] as const).map(f => <button key={f} aria-pressed={format === f}
        onClick={() => { setFormat(f); setNotice(undefined); }}>{f === '合并' ? '合并需求' : '按' + f}</button>)}
        <label className="check"><input type="checkbox" checked={short} onChange={e => setShort(e.target.checked)}/>精简</label>
      </div>
      {blocked ? <p role="status">{blocked}</p> : <>
        <small>穿戴缺 {needs.length} · 排除 {skipped} · 抵扣 {matches.size} · 仍需 {remaining.length} · 待判 {unknown.filter(x=>!x.endsWith("未导入")).length} 个部位 · 未导入 {absent} 人</small><small>已选 {selected.length} 人 · {stock||drops?'模拟抵扣 '+[stock?'仓库':'',drops?'掉落':''].filter(Boolean).join('、'):'不抵扣'} · {waive?'高品级免孔和绿字':'高品级同样检查所选条件'}</small>
        {unknown.length>0&&<p role="status">未计入 · {unknown.join("、")}</p>}
        <textarea readOnly ref={preview} rows={8} aria-label="待复制清单" value={text}/>

      </>}
    </section>
    {!blocked && needs.length > 0 && <details><summary>核对抵扣与临时排除（取消勾选即排除）</summary>
      {selected.map(p => <div className="wish-bar" key={p.id}><b>{p.name}</b>
        {needs.filter(n => n.character === p.id).map(n => {
          const match = matches.get(n.id);
          return <label className="check" key={n.id}><input type="checkbox" checked={!excluded.includes(n.id)}
            onChange={e => setExcluded(e.target.checked ? excluded.filter(x => x !== n.id) : [...excluded,n.id])}/>
            {n.slot}{match && ' · ' + match.from + ' ' + match.item.label}</label>;
        })}</div>)}
    </details>}
    {!blocked&&<div className="wish-bar wish-copy"><button className="primary" onClick={copy}>复制清单</button><span role="status">{notice?.text === text && notice.message}</span></div>}
  </div>;
}
