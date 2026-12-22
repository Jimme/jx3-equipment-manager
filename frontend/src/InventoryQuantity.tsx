import { requestId as newRequestId } from './requestId';
import { useState, useEffect } from 'react';

type QuantityDraft = { label?:string; quantity: string; version: number; requestId: string; original: string };
const drafts = new Map<string, QuantityDraft>();
if (typeof window !== 'undefined') window.addEventListener('beforeunload', event => {
  if (drafts.size) { event.preventDefault(); event.returnValue = ''; }
});
import { api, isMutationUncertain, optionalInteger } from './api';
import type { InventoryItem, Run } from './types';

type Target='warehouse'|'drops';
export function guardQuantities(run:Run,target:Target,items:InventoryItem[]):Run {
  return async(action,success,close,reload)=>{
    const affected=items.flatMap(item=>{
      const key=[item.account_id,target,item.id].join('/');
      const draft=drafts.get(key);
      return draft?[{item,key,draft}]:[];
    });
    if(affected.some(a=>isMutationUncertain(a.draft.requestId))){
      window.alert('数量修改结果未确定，请先核对上一笔操作。');return false;
    }
    if(affected.length&&!window.confirm(affected.map(({item,draft})=>
      item.label+' 已存 '+item.quantity+' 件，草稿 '+(draft.quantity||'空')).join('\n')+'\n按已存数量操作，成功后放弃上述草稿？'))return false;
    return run(async()=>{
      await action();
      for(const {key,draft} of affected)if(drafts.get(key)===draft){
        drafts.delete(key);
        window.dispatchEvent(new CustomEvent('jx3-discard-quantity',{detail:key}));
      }
    },success,close,reload);
  };
}

export function MissingQuantities({accountId,daily}:{accountId:string;daily:Record<Target,InventoryItem[]>}){
  const [,render]=useState(0);
  if(!drafts.size)return null;
  const present=new Set(['warehouse','drops'].flatMap(t=>daily[t as Target].map(item=>[accountId,t,item.id].join('/'))));
  return <>{Array.from(drafts).map(([key,draft])=>key.startsWith(accountId+'/')&&!present.has(key)&&
    <div role="status" key={key}>{key.includes('/drops/')?'掉落':'库存'} {draft.label} 原记录已移除，数量草稿 {draft.quantity||'空'}
      <button disabled={isMutationUncertain(draft.requestId)} onClick={()=>{drafts.delete(key);render(n=>n+1)}}>放弃草稿</button>
    </div>)}</>;
}

export function InventoryQuantity({ accountId, target, item, pending, run }: { accountId: string; target: 'warehouse' | 'drops'; item: InventoryItem; pending: boolean; run: Run }) {
  const key = [accountId, target, item.id].join('/');
  const [editor, update] = useState<QuantityDraft | null>(() => drafts.get(key) ?? null);
  useEffect(()=>{
    const discard=(event:Event)=>{if((event as CustomEvent<string>).detail===key)update(null)};
    window.addEventListener('jx3-discard-quantity',discard);
    return ()=>window.removeEventListener('jx3-discard-quantity',discard);
  },[key]);
  function setEditor(value: QuantityDraft | null) {
    if (value && (value.quantity !== value.original || isMutationUncertain(value.requestId))) drafts.set(key, value);
    else drafts.delete(key);
    update(value);
  }
  if (!editor) return <button className="quantity-button" title="点击修改数量" aria-label={`修改${item.label}数量`} disabled={pending} onClick={() => setEditor({ label:item.label+" "+item.equipment.name, original: String(item.quantity), quantity: String(item.quantity), version: item.version, requestId: newRequestId() })}>{item.quantity} 件 <span aria-hidden="true">✎</span></button>;
  return <form className="inline-quantity" onSubmit={e => {
    e.preventDefault();
    if (!isMutationUncertain(editor.requestId) && Number(editor.quantity) === item.quantity && editor.version === item.version) { setEditor(null); return; }
    if (Number(editor.quantity) === 0 && !window.confirm(target === 'warehouse' ? '移除此项库存？角色穿戴不变。' : '移除此条掉落？共享仓库不变。')) return;
    void run(() => api(`/accounts/${accountId}/${target}/${item.id}/quantity`, 'POST', { request_id: editor.requestId, expected_version: editor.version, quantity: optionalInteger(editor.quantity) }), '数量已更新', () => setEditor(null));
  }}><input aria-label="实际数量" autoFocus required type="number" min="0" max="2147483647" value={editor.quantity} disabled={pending} onChange={e => setEditor({ ...editor, quantity: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setEditor(null); } }}/><button aria-label="保存数量" title="保存数量" disabled={pending}>✓</button><button type="button" aria-label="取消修改数量" title="取消" disabled={pending} onClick={() => setEditor(null)}>×</button>
    {item.version !== editor.version && <span className="quantity-conflict">最新为 {item.quantity} 件，本次输入仍保留。<button type="button" disabled={pending} onClick={() => setEditor({ ...editor, original: String(item.quantity), version: item.version, requestId: newRequestId() })}>按最新版本继续</button></span>}
  </form>;
}
