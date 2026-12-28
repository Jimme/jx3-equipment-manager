import {confirmRisk} from './Modal'
import {comparePendant,parseFacts} from './Pendant'
import { requestId as newRequestId } from './requestId';
import { Fragment, useRef, useLayoutEffect, useEffect, useMemo, useState } from 'react';
import { api, isMutationUncertain, optionalInteger } from './api';
import { choiceSummary } from './ChoicesFields';

import { InventoryQuantity, guardQuantities, MissingQuantities } from './InventoryQuantity';
import { EquipmentForm } from './EquipmentForm';
import { Tabs } from './Tabs';
import { Modal } from './Modal';
import type { DailyData, Data, HistoryItem, InventoryItem, Run } from './types';

export type StockTarget = 'warehouse' | 'drops';
export type InventorySelection = { tab: StockTarget | 'gaps' | 'history'; equipmentType?: string; person?:string; slot?:string };
export type InventoryDialog = ({ kind: 'add'; target: StockTarget; equipmentType?: string; grade?: number; cycle?:string } | { kind: 'edit'; target: StockTarget; item: InventoryItem } | { kind: 'transfer'; inline?:boolean; item: InventoryItem }) & { requestId: string };

function candidateStatus({equipment:e}:InventoryItem,target:number,mode:string,prior:number|null){
 if(e.actual_grade<target)return '仅提升品级'
 if(e.actual_grade>target||mode==='grade')return '可达标'
 const socket=e.socket_applicable?e.has_constitution_socket:true
 if(socket===false||e.green_stats_ok===false)return prior===target?'仅改善属性':'仅提升品级'
 return socket&&e.green_stats_ok?'可达标':'仅提升品级 · 待核实'
}

function equipmentName(data: Data, type: string) {
  return type === 'ring' ? '戒指' : data.workspace.slots.find(s => s.key === type)?.name ?? type;
}

type TransferNotice={account:string;id:string;message:string};
async function transfer(endpoint:string,body:unknown,items:InventoryItem[],quantity:number) {
  const result=await api<{event_id:string}>(endpoint,'POST',body);
  if(!result.event_id)return;
  const item=items[0];
  const detail:TransferNotice={account:item.account_id,id:result.event_id,
    message:(items.length===1?item.label:items.length+' 组')+' · 入库 '+quantity+' 件 · 所选剩余 '+(items.reduce((sum,i)=>sum+i.quantity,0)-quantity)+' 件'};
  window.dispatchEvent(new CustomEvent('jx3-transfer',{detail:{...detail,part:items.length===1?item.equipment.equipment_type:''}}));
}

function stockFor(rows:InventoryItem[],item:InventoryItem){
  const found=rows.find(r=>r.config_id===item.config_id)
  return found?{id:found.id,version:found.version,quantity:found.quantity}:null
}
export function stockChange(count:number,item:InventoryItem,n=item.quantity){
  return '仓库 '+count+' + '+n+' → '+(count+n)
}
function extraInfo(item:InventoryItem){
  return [choiceSummary(item.choices,item.equipment.equipment_type==='weapon'),item.equipment.note].filter(Boolean).join(' · ')
}

function attributes({equipment:e}:InventoryItem, detailed=true){
  const hole=e.equipment_type==='ring'?'不适用':e.has_constitution_socket==null?'未知':e.has_constitution_socket?'有':'无'
  const f=parseFacts(e)
  const detail=[f.item&&'#'+f.item,f.quality==='orange'&&(f.confirmed?'已核实归属':'归属待核实'),
    f.limit!=null&&'上限'+f.limit,f.level!=null&&'精炼'+f.level+'增量'+f.gain,
    e.base_constitution_override!=null&&'白字'+e.base_constitution_override,f.holes&&f.holes+'孔',f.special&&'特殊附魔'].filter(Boolean).join(' · ')
  return (detailed&&detail?detail+' · ':'')+(f.quality==='orange'?'橙坠 · ':f.quality==='normal'?'普通 · ':'')+'体质孔：'+hole+(!e.socket_applicable&&e.equipment_type!=='ring'?'（免孔）':'')+'，绿字：'+(e.green_stats_ok==null?'未知':e.green_stats_ok?'达标':'未达标')
}

export function quickTransferDrop(item: InventoryItem, run: Run, warehouse:InventoryItem[], close?: () => void, quantity = item.quantity) {
  let explained = false;
  try { explained = localStorage.getItem('jx3-drop-transfer-explained') === 'yes'; } catch { /* Optional storage. */ }
  if (!explained && !window.confirm(`一键入库表示确认已获得且仍可共享。本次转入「${item.label}」${item.equipment.pendant?attributes(item):''} ${extraInfo(item)} 共 ${quantity} 件，剩余 ${item.quantity-quantity} 件。${stockChange(stockFor(warehouse,item)?.quantity??0,item,quantity)}。确认入库？`)) return;
  try { localStorage.setItem('jx3-drop-transfer-explained', 'yes'); } catch { /* Explain again without storage. */ }
  void guardQuantities(run,'drops',[item])(() => transfer(`/accounts/${item.account_id}/drops/${item.id}/transfer`, {
    request_id: newRequestId(), expected_version: item.version, expected_stock:stockFor(warehouse,item), quantity,
  },[item],quantity), `已入库 ${quantity} 件，剩余 ${item.quantity-quantity} 件`, close);
}

export function InventoryWorkspace({ onReturn, data, invalidDraft, run, pending, error, selection, setSelection, dialog, setDialog }: {
  data: Data; invalidDraft: boolean; run: Run; pending: boolean; error: string;
  onReturn:()=>void; selection: InventorySelection | null; setSelection: (selection: InventorySelection | null) => void;
  dialog: InventoryDialog | null; setDialog: (dialog: InventoryDialog | null) => void;
}) {
  const [action,setAction]=useState<'edit'|'transfer'|'remove'>('edit')
  function switchAction(next:typeof action){
    if(dialog?.kind!=='edit'||pending||invalidDraft)return
    if(isMutationUncertain(dialog.requestId)){window.alert('请先核对上一笔操作');return}
    if(dirty&&!confirm('放弃当前草稿并重新读取已保存配置？取消可继续编辑。'))return
    const target=dialog.target
    void run(async()=>{
      const fresh=await api<DailyData>(path+'/daily?include_gaps=false')
      const found=fresh[target].find(x=>x.id===dialog.item.id)
      if(!found||found.version!==dialog.item.version)throw new Error('配置或数量已变化，请关闭并刷新后核对。')
      setDirty(false);setAction(next)
      setDialog({...dialog,item:found,requestId:newRequestId()})
    },'',undefined,false)
  }
  const tab = selection?.tab;
  const equipmentType = selection?.equipmentType;
  const [improvementsOnly, setImprovementsOnly] = useState(false);
  const [characterFilter, setCharacterFilter] = useState('');
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [reloadHistory,retryHistory]=useState(0)
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [selectedDrops, setSelectedDrops] = useState<Record<string, number>>({});
  const [gapResult, setGapResult] = useState<{ snapshot: DailyData; data?: Pick<DailyData, 'gaps' | 'warehouse'>; error?: string } | null>(null);
  const [gapRetry, setGapRetry] = useState(0);
  useEffect(() => setSelectedDrops({}), [tab, equipmentType]);
  const daily = data.daily!;
  const stocks=useMemo(()=>new Map(daily.warehouse.map(i=>[i.config_id,i.quantity])),[daily.warehouse])
  const path = `/accounts/${data.accountId}`;
  const targetGrade = data.matrix!.account.target_grade;
  useEffect(() => {
    if (tab !== 'gaps' || targetGrade === null) {
      setGapResult(null);
      return;
    }
    let active = true;
    api<Pick<DailyData, 'gaps' | 'warehouse'>>(`${path}/daily?skip_unconfigured_gaps=true&gaps_only=true`).then(result => {
      if (active) setGapResult({ snapshot: daily, data: result });
    }).catch(e => {
      if (active) setGapResult({ snapshot: daily, error: e.message });
    });
    return () => { active = false; };
  }, [tab, targetGrade, path, daily, gapRetry]);
  useEffect(() => {
    if (characterFilter && !data.matrix!.characters.some(c => c.id === characterFilter)) setCharacterFilter('');
  }, [data.matrix, characterFilter]);
  const dismiss = () => { setAction('edit'); setDirty(false); setDialog(null); };
  const close = () => {
    if (pending) return;
    if (dirty && !window.confirm('本次装备输入还没保存，关闭会丢弃。确定关闭？')) return;
    dismiss();
  };
  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);
  useEffect(() => {
    let active = true;
    if (tab === 'history') {
      setHistoryLoading(true); setHistoryError('');
      api<HistoryItem[]>(`${path}/history`).then(items => { if (active) setHistory(items); })
        .catch(e => { if (active) setHistoryError(e.message); }).finally(() => { if (active) setHistoryLoading(false); });
    }
    return () => { active = false; };
  }, [tab, data.daily, path,reloadHistory]);


  const stockTab = tab === 'warehouse' || tab === 'drops' ? tab : null;
  const stock = stockTab ? daily[stockTab] : [];
  const visibleItems = equipmentType ? stock.filter(item => item.equipment.equipment_type === equipmentType) : stock;
  const items=dialog?.kind==='transfer'&&dialog.inline&&!visibleItems.some(i=>i.id===dialog.item.id)?[...visibleItems,dialog.item]:visibleItems
  const visibleKey=(row:InventoryItem)=>JSON.stringify([row.equipment.equipment_type,row.equipment.actual_grade,row.equipment.name,row.equipment.cycle_origin_id,attributes(row,false)])
  const ambiguous=new Set<string>(),seen=new Set<string>()
  for(const row of items){
    const key=visibleKey(row)
    if(seen.has(key))ambiguous.add(key)
    seen.add(key)
  }
  const distinction=(item:InventoryItem)=>ambiguous.has(visibleKey(item))?
    [item.equipment.name,attributes(item),extraInfo(item)].filter(Boolean).join(' · '):''
  const chosenDrops = tab === 'drops' ? items.filter(item => item.id in selectedDrops) : [];
  const changedDrops = chosenDrops.filter(item => item.version !== selectedDrops[item.id]);
  const missingDrops = Object.keys(selectedDrops).length - chosenDrops.length;
  const dropsNeedReview = changedDrops.length > 0 || missingDrops > 0;
  const describe = (item: InventoryItem) =>
    `${item.equipment.actual_grade}${item.equipment.name ? ` · ${item.equipment.name}` : ''}。${attributes(item)}。${choiceSummary(item.choices, item.equipment.equipment_type === 'weapon')}${item.equipment.note ? `。备注：${item.equipment.note}` : ''}`;
  const [receipt,setReceipt]=useState<TransferNotice>();
  const [plan,setPlan]=useState<{endpoint:string;title:string;changes:string[];token:string}>();
  const [undoError,setUndoError]=useState('');
  useEffect(()=>{
    const receive=(event:Event)=>{
      const detail=(event as CustomEvent<TransferNotice & {part:string}>).detail;
      if(detail.account===data.accountId)setReceipt({...detail,message:(detail.part?equipmentName(data,detail.part)+' · ':'')+detail.message});
    };
    window.addEventListener('jx3-transfer',receive);
    return ()=>window.removeEventListener('jx3-transfer',receive);
  },[data]);
  useEffect(()=>{
    if(!receipt)return;
    const timer=setTimeout(()=>setReceipt(undefined),12000);
    return ()=>clearTimeout(timer);
  },[receipt]);
  function undo(item:Pick<HistoryItem,'id'|'title'>) {
    const endpoint=path+'/history/'+item.id+'/undo';
    setUndoError('');
    void run(async()=>{
      try {
        const preview=await api<{changes:string[];token:string}>(endpoint);
        setPlan({...preview,endpoint,title:item.title});
      } catch(e){setUndoError(e instanceof Error?e.message:'无法预览撤销');}
    },'',undefined,false);
  }
  async function deleteItem(item: InventoryItem, target: StockTarget, one=false) {
    const current = daily[target].find(row => row.id === item.id);
    if (!current) { void run(async () => { throw new Error('记录已移除，请核对最新列表'); }); return; }
    if(dialog && isMutationUncertain(dialog.requestId)){window.alert('请先核对上一笔操作');return;}
    if(current.version!==item.version){window.alert('记录已变化，请重新打开后核对数量');return;}
    const quantity=one?current.quantity-1:0;
    const label = target === 'warehouse' ? '库存' : '掉落';
    if (!await confirmRisk(`删除${equipmentName(data,current.equipment.equipment_type)}${label}「${current.label}」${one?'1 件':'全部 '+current.quantity+' 件'}？${current.quantity} → ${quantity} 件\n${describe(current)}。角色穿戴不变。${dirty ? '本次未保存的更正草稿会放弃。' : ''}`,one?'删除一件':'删除'+label+' ×'+current.quantity)) return;
    void guardQuantities(run,target,[current])(() => api(`${path}/${target}/${current.id}/quantity`, 'POST', {
      request_id: newRequestId(), expected_version: current.version, quantity,
    }), `已删除${label}，剩余 ${quantity} 件，可在操作记录恢复`, dialog ? dismiss : undefined);
  }
  function removeActions(item: InventoryItem,target:StockTarget) {
    const label=target==='warehouse'?'库存':'掉落';
    const remove=<button type="button" className="danger" disabled={invalidDraft||pending} onClick={()=>deleteItem(item,target)}>{item.quantity>1?'删除整组 ×'+item.quantity:'删除'+label}</button>;
    return <span className="remove-actions">
      {item.quantity>1&&<button type="button" disabled={invalidDraft||pending} onClick={()=>deleteItem(item,target,true)}>减 1 件</button>}
      {remove}
    </span>;
  }
  function transferAll(item: InventoryItem) {
    quickTransferDrop(item, run, daily.warehouse, dialog ? dismiss : undefined);
  }
  async function clearWarehouse() {
    const warehouse = daily.warehouse;
    const total = warehouse.reduce((count, item) => count + item.quantity, 0);
    if (!warehouse.length || !await confirmRisk(`清空「${data.matrix!.account.name}」共享仓库的全部 ${warehouse.length} 种配置、${total} 件装备？包含所有品级和筛选隐藏的库存。确认后先自动备份，再清空库存。可从近期操作记录尝试恢复。`)) return;
    void guardQuantities(run,'warehouse',warehouse)(() => api(`${path}/warehouse/clear`, 'POST', {
      request_id: newRequestId(), versions: Object.fromEntries(warehouse.map(item => [item.id, item.version])),
    }), '已备份并清空共享仓库');
  }
  const currentGaps = gapResult?.snapshot === daily ? gapResult : null;
  const gapData = currentGaps?.data;
  const warehouseById = useMemo(() => new Map([...(data.daily?.warehouse??[]),...(gapData?.warehouse??[])].map(item => [item.id, item])), [gapData,data.daily]);
  useLayoutEffect(()=>{
    if (selection?.tab==='gaps') {
      setCharacterFilter(selection.person??'');
      setImprovementsOnly(false);
    }
  },[selection]);
  useEffect(()=>{
    if (tab==='gaps'&&gapData) document.querySelector<HTMLElement>('.gap-filters')?.focus();
  },[gapData,selection,tab]);
  const visibleGaps = gapData?.gaps.filter(gap =>
    (!selection?.slot || gap.slot===selection.slot) && (!characterFilter || gap.character_id === characterFilter) && (!improvementsOnly || gap.candidate_ids.length > 0)
  ) ?? [];
  const stockTitle = stockTab === 'warehouse' ? '共享仓库' : '团本掉落';
  const inline=dialog?.kind==='transfer'&&tab==='drops'&&items.some(i=>i.id===dialog.item.id)&&dialog.inline
  const modalTitle = dialog?.kind === 'add' ? (dialog.target === 'warehouse' ? '添加共享库存' : '记录团本掉落') + (dialog.equipmentType ? ` · ${equipmentName(data, dialog.equipmentType)}` : '') : dialog?.kind === 'edit' ? `更正${dialog.target === 'warehouse' ? '库存' : '掉落'} · ${equipmentName(data, dialog.item.equipment.equipment_type)}` : '确认获得并转入仓库';

  return <section id="inventory" className="daily-section" aria-label="账号仓库与团本掉落">
    <div className="daily-heading">
      {stockTab && <h3>{stockTitle}{equipmentType && ` · ${equipmentName(data, equipmentType)}`}</h3>}
      {stockTab && <div className="button-row">{equipmentType && <button className="primary" disabled={pending || !data.cycleId} onClick={() => setDialog({ kind: 'add', target: stockTab, equipmentType, requestId: newRequestId() })}>{stockTab === 'warehouse' ? '添加此部位库存' : '记录此部位掉落'}</button>}
            {equipmentType && <button disabled={pending} onClick={() => setSelection({ tab: stockTab })}>查看全部部位</button>}
            {stockTab === 'warehouse' && !equipmentType && daily.warehouse.length>0 && <details data-actions><summary>更多操作</summary><button className="danger" disabled={pending} onClick={clearWarehouse}>清空共享仓库</button></details>}
            {stockTab === 'drops' && !equipmentType && daily.drops.length > 0 && <details data-actions><summary>更多操作</summary><button className="danger" disabled={pending} onClick={async () => { if (await confirmRisk(`清空「${data.matrix!.account.name}」全部 ${daily.drops.reduce((a,x)=>a+x.quantity,0)} 件掉落？仓库和角色装备不会改变。可从近期操作记录尝试恢复。`)) void guardQuantities(run,'drops',daily.drops)(() => api(`${path}/drops/clear`, 'POST', { request_id: newRequestId(), expected_version: daily.drop_version }), '已清空掉落备忘，仓库未改变'); }}>清空本次掉落</button></details>}
      </div>}
      {stockTab && <button className="quiet-button" disabled={pending} onClick={() => setSelection(null)}>收起明细</button>}
    </div>
    <MissingQuantities accountId={data.accountId} daily={daily}/>
    {receipt&&<div className="transfer-notice" aria-live="polite">{receipt.message} <button disabled={pending} onClick={()=>undo({id:receipt.id,title:'掉落入库'})}>撤销本次入库</button><button onClick={()=>setReceipt(undefined)}>收起</button></div>}
    {undoError&&<div role="alert" className="error">{undoError} <button onClick={()=>setUndoError('')}>知道了</button></div>}
    {plan&&<Modal title={'撤销 · '+plan.title} close={()=>setPlan(undefined)} busy={pending}>
      <div className="undo-changes">{plan.changes.map((change,i)=><p key={i}>{change}</p>)}</div>
      {error&&<p role="alert">{error}</p>}
      <div className="dialog-actions"><button disabled={pending} autoFocus onClick={()=>setPlan(undefined)}>取消</button>
      <button className="primary" disabled={pending} onClick={()=>void run(()=>api(plan.endpoint,'POST',{request_id:newRequestId(),token:plan.token}),
        '已撤销 · '+plan.title,()=>{setPlan(undefined);setReceipt(undefined)})}>确认恢复</button></div>
    </Modal>}
    <div className="daily-content" id="daily-panel" role="region" aria-label="装备明细" hidden={!tab}>
      {(tab === 'warehouse' || tab === 'drops') && <>
        {tab === 'drops' && (items.length > 0 || missingDrops > 0) && <div className="batch-toolbar">
          <button disabled={pending || !items.length} onClick={() => setSelectedDrops(Object.fromEntries(items.map(item => [item.id, item.version])))}>选择当前筛选结果</button>
          {!!Object.keys(selectedDrops).length&&<><button disabled={pending || !Object.keys(selectedDrops).length} onClick={() => setSelectedDrops({})}>取消选择</button>
          <button className="primary" disabled={pending || !chosenDrops.length || dropsNeedReview} onClick={() => {
            const chosen = chosenDrops;
            const quantity = chosen.reduce((sum, item) => sum + item.quantity, 0);
            if (!window.confirm(`确认已获得并入库所选 ${chosen.length} 种配置，共 ${quantity} 件？\n${chosen.map(item => `${equipmentName(data,item.equipment.equipment_type)} · ${item.label} ${item.equipment.name} · ${data.workspace.cycles.find(c=>c.id===item.equipment.cycle_origin_id)?.name} · ${attributes(item)} · ${extraInfo(item)} ×${item.quantity}，${stockChange(stocks.get(item.config_id)??0,item)}`).join('\n')}\n其他及隐藏掉落不变；任一冲突整批不保存。`)) return;
            void guardQuantities(run,'drops',chosen)(() => transfer(`${path}/drops/batch-transfer`, { request_id: newRequestId(), rows: chosen.map(i=>({id:i.id,expected_version:i.version,expected_stock:stockFor(daily.warehouse,i)})) },chosen,quantity), '所选掉落已整批入库', () => setSelectedDrops({}));
          }}>所选一键入库 · {Object.keys(selectedDrops).length} 项</button></>}
          {dropsNeedReview && <><span role="status" className="error">{changedDrops.length > 0 && `${changedDrops.length} 项已变化。 `}{missingDrops > 0 && `${missingDrops} 项已移除。 `}请核对当前件数。</span>
            <button disabled={pending} onClick={() => setSelectedDrops(Object.fromEntries(chosenDrops.map(item => [item.id, item.version])))}>采用最新选择</button></>}
        </div>}
        {!data.cycleId && <p className="hint">请先在“装备周期”中创建装备周期。</p>}
        {items.length === 0 ? <p className="small-empty">{tab === 'warehouse' ? '共享仓库还没有库存。' : '本次还没有记录掉落。'}</p> : <div className="daily-table-scroll"><table className="daily-table stock-detail"><thead><tr>{tab==='drops'&&<th>选择</th>}<th>部位</th><th>品级</th><th>配置</th><th>数量</th><th>操作</th></tr></thead><tbody>{items.map(item => <Fragment key={item.id}><tr>
          {tab==='drops'&&<td><label className="check"><input type="checkbox" aria-label={`选择掉落${item.label} ${item.equipment.actual_grade}品 ${distinction(item)}`.trim()} checked={item.id in selectedDrops} onChange={e => setSelectedDrops(old => { const next = { ...old }; if (e.target.checked) next[item.id] = item.version; else delete next[item.id]; return next; })}/></label></td>}
          <td>{equipmentName(data,item.equipment.equipment_type)}</td><td><strong>{item.equipment.actual_grade}</strong></td>
          <td>{item.equipment.name} {attributes(item,ambiguous.has(visibleKey(item)))}
            {ambiguous.has(visibleKey(item))&&<small className="stock-diff">
              {choiceSummary(item.choices,item.equipment.equipment_type==='weapon')} {item.equipment.note.length>24?item.equipment.note.slice(0,10)+'…'+item.equipment.note.slice(-12):item.equipment.note}
            </small>}
            {item.equipment.cycle_origin_id!==data.cycleId&&<small>{data.workspace.cycles.find(c=>c.id===item.equipment.cycle_origin_id)?.name}</small>}
            {tab === 'drops' && item.id in selectedDrops && item.version !== selectedDrops[item.id] && <span className="error"> · 已变化</span>}
             {(ambiguous.has(visibleKey(item))?item.equipment.note.length>24:item.equipment.pendant||item.equipment.note||choiceSummary(item.choices,item.equipment.equipment_type==='weapon'))&&<details className="item-details"><summary>详情</summary><p>{!ambiguous.has(visibleKey(item))&&<>{item.equipment.pendant&&attributes(item)} {choiceSummary(item.choices,item.equipment.equipment_type==='weapon')} </>}{item.equipment.note}</p></details>}
          </td>
          <td><InventoryQuantity accountId={data.accountId} target={tab} item={item} run={run} pending={pending}/></td>
          <td><div className="button-row">
            {tab === 'drops' && <>


              <button disabled={pending} aria-description={distinction(item)} onClick={() => transferAll(item)}>{item.quantity>1?'全部入库':'一键入库'} · {item.quantity} 件</button><small>{stockChange(stocks.get(item.config_id)??0,item)}</small>
              {item.quantity>1&&<button disabled={pending} aria-description={distinction(item)} onClick={() => setDialog({ kind: 'transfer', inline:matchMedia('(min-width: 721px)').matches, item, requestId: newRequestId() })}>部分入库</button>}
            </>}
            <details data-actions className="row-more"><summary aria-label={equipmentName(data,item.equipment.equipment_type)+item.label+(distinction(item)?" "+distinction(item):"")+" 更多"}>更多</summary>
            <button disabled={pending} onClick={() => setDialog({ kind: 'edit', target: stockTab!, item, requestId: newRequestId() })}>编辑</button>
              {removeActions(item,tab)}
            </details>
          </div></td>
        </tr>
          {inline&&dialog?.kind==='transfer'&&dialog.item.id===item.id&&<tr><td colSpan={6}>
            <InlineTransfer close={close}>
              {error&&<p role="alert" className="error">{error}</p>}
              <DropTransfer data={data} item={dialog.item} requestId={dialog.requestId} run={run} pending={pending||invalidDraft} close={close} savedClose={dismiss} onDirty={setDirty}/>
            </InlineTransfer>
          </td></tr>}
        </Fragment>)}</tbody></table></div>}
      </>}
      {tab === 'gaps' && <>
        {data.matrix!.account.target_grade === null ? <p className="small-empty">请先设置目标品级，再查看缺口明细。</p> : <>
          <div className="gap-filters" tabIndex={-1}>{selection?.slot?<><button onClick={onReturn}>返回原格</button><button onClick={()=>setSelection({tab:'gaps'})}>查看全部缺口</button></>:data.matrix!.characters.length > 1 && <label>角色<select aria-label="缺口角色" value={characterFilter} onChange={e => setCharacterFilter(e.target.value)}><option value="">全部角色</option>{data.matrix!.characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}<label className="check"><input type="checkbox" checked={improvementsOnly} onChange={e => setImprovementsOnly(e.target.checked)}/>只看仓库可改善</label><span className="hint">仅供参考 · 使用后请手动减记</span></div>
          {data.matrix!.characters.filter(c=>!characterFilter||characterFilter===c.id).map(c=>{
            const count=Object.values(data.matrix!.cells[c.id]).filter(x=>x.reasons.includes('待识别')).length
            return !c.imported||count?<small key={c.id}>{c.name} · {!c.imported?'未导入':count+' 格待核实'}，未计入缺口　</small>:null
          })}
          {currentGaps?.error ? <p role="alert" className="error">{currentGaps.error} <button onClick={() => { setGapResult(null); setGapRetry(value => value + 1); }}>重试</button></p> :
            !gapData ? <p className="small-empty" role="status">正在读取缺口…</p> :
            visibleGaps.length === 0 ? <p className="small-empty">{improvementsOnly ? '当前没有可改善项，可取消筛选查看全部缺口。' : '当前筛选下没有缺口记录。'}</p> : <div className="daily-table-scroll"><table className="daily-table"><thead><tr><th>角色 / 部位</th><th>当前装备</th><th>未达标原因</th><th>可改善的共享库存</th></tr></thead><tbody>{visibleGaps.map(gap => <tr key={`${gap.character_id}:${gap.slot}`}>
            <td>{gap.character_name} · {gap.slot_name}</td><td>{gap.current_label}</td>
            <td>{gap.reasons.join('；')}</td><td>{gap.candidate_ids.length === 0 ? <span className="hint">暂无确定改善</span> : <div className="candidate-list">{gap.candidate_ids.map(id => {
              const item = warehouseById.get(id);
              if (!item) return null;
              const worn=gap.current_equipment??data.matrix!.cells[gap.character_id]?.[gap.slot]?.equipment
              const r=worn&&comparePendant(worn,item)
              if(r)return <span key={id}>{item.equipment.name} {item.label} · {r.result} · {r.text}</span>
              return <span key={id}>{item.label} · {attributes(item)} · {candidateStatus(item,targetGrade!,data.matrix!.account.comparison_mode,gap.actual_grade)} × {item.quantity}　</span>;
            })}</div>}
            {['有取舍','待核实','持平','不推荐'].map(group=>{
              const rows=(gap.tradeoff_ids??[]).flatMap(id=>{
                const item=warehouseById.get(id)
                if(!item)return []
                const r=gap.current_equipment&&comparePendant(gap.current_equipment,item)
                return (r?.result??'有取舍')===group?[<p key={id}>{item.label} {item.equipment.name} · {r?.text??attributes(item)}</p>]:[]
              })
              return rows.length?<details key={group}><summary>{group} · {rows.length}</summary>{rows}</details>:null
            })}</td>
          </tr>)}</tbody></table></div>}
        </>}
      </>}
      {tab === 'history' && <>{historyError && <p role="alert" className="message error">{historyError} <button onClick={()=>retryHistory(x=>x+1)}>重试读取记录</button></p>}{historyError?null:historyLoading ? <p className="small-empty">正在读取操作记录…</p> : history.length === 0 ? <p className="small-empty">还没有装备、仓库或掉落操作记录。</p> : <ol className="history-list">{history.map(item => <li key={item.id}><div><strong>{data.matrix!.account.name} · {item.title}</strong>{item.undoable&&<button disabled={pending} onClick={()=>{undo(item);}}>撤销并恢复</button>}{item.undone&&<small>已撤销</small>}<time>{new Date(item.created_at).toLocaleString('zh-CN')}</time></div><p>{item.summary.replaceAll('（附魔未录入）','').replaceAll('（附魔未录入，五彩石未录入）','').replaceAll('（附魔未录入，','（')}</p></li>)}</ol>}</>}
    </div>

    {dialog && !inline && <Modal title={modalTitle} close={close} busy={pending} compact>{invalidDraft && <p role="alert">原账号已失效，已停止提交。请核对草稿后关闭。</p>}{error && <p role="alert" className="message error">{error}</p>}
      {dialog.kind === 'add' && <AddInventory key={dialog.requestId} data={data} target={dialog.target} equipmentType={dialog.equipmentType} grade={dialog.grade} cycle={dialog.cycle} onContinue={(grade,cycle)=>{
        setDirty(false);setDialog({kind:'add',target:'drops',grade,cycle,requestId:newRequestId()});
      }} requestId={dialog.requestId} run={run} pending={pending || invalidDraft} close={close} savedClose={dismiss} onDirty={setDirty}/>}
      {dialog.kind==='edit'&&<>
       <Tabs title="操作" labels={dialog.target==='drops'?['更正配置','入库','减少或删除']:['更正配置','减少或删除']}
        active={action==='edit'?0:action==='transfer'?1:dialog.target==='drops'?2:1}
        select={i=>switchAction(i===0?'edit':i===1&&dialog.target==='drops'?'transfer':'remove')}/>
       {action==='edit'?<EditInventory key={dialog.requestId} data={data} target={dialog.target} item={dialog.item} requestId={dialog.requestId} run={run} pending={pending||invalidDraft} close={close} savedClose={dismiss} onDirty={setDirty}/>:
        action==='remove'?<div className="inset"><b>{data.matrix!.account.name} · {dialog.item.label} × {dialog.item.quantity}</b>
        <p>{describe(dialog.item)}</p>{removeActions(dialog.item,dialog.target)}</div>:
        <DropTransfer key={dialog.requestId} data={data} item={dialog.item} requestId={dialog.requestId} run={run} pending={pending||invalidDraft} close={close} savedClose={dismiss} onDirty={setDirty}/>}
      </>}
      {dialog.kind === 'transfer' && <DropTransfer key={dialog.requestId} data={data} item={dialog.item} requestId={dialog.requestId} run={run} pending={pending || invalidDraft} close={close} savedClose={dismiss} onDirty={setDirty}/>}
    </Modal>}
  </section>;
}

type ActionProps = { data: Data; run: Run; pending: boolean; close: () => void; savedClose: () => void; onDirty: (dirty: boolean) => void; requestId: string };

function AddInventory({ data, target, equipmentType, grade, cycle, onContinue, requestId, run, pending, close, savedClose, onDirty }: ActionProps & { target: StockTarget; equipmentType?: string; grade?: number; cycle?:string; onContinue:(grade:number,cycle:string)=>void }) {
  const [type, setType] = useState(equipmentType ?? '');
  const [quantity, setQuantity] = useState('1');
  const [specificDirty, setSpecificDirty] = useState(false);
  return <EquipmentForm correction={{quantity:Number(quantity),items:data.daily![target]}} data={data} type={type} initialGrade={grade} initialCycle={cycle} onContinue={target==='drops'?onContinue:undefined} run={run} pending={pending} close={close} savedClose={savedClose} onDirty={onDirty} onSpecificDirty={setSpecificDirty} extraDirty={quantity !== '1' || type !== (equipmentType ?? '')} submitLabel={target === 'warehouse' ? '保存库存' : '保存掉落'} success={target === 'warehouse' ? '已添加共享库存' : '已记录掉落'}
    leadingFields={<div className="form-grid">{!equipmentType && <label>装备部位<select autoFocus required aria-label="库存装备部位" value={type} onChange={e => {
      if (specificDirty && !window.confirm('更换部位会清除本次部位专属属性和附加配置，原周期与品级会保留。确定继续？')) return;
      setType(e.target.value);
    }}>{!type&&<option value="">{cycle?'选择下一部位':'请选择部位'}</option>}{data.workspace.slots.filter(s => s.key !== 'ring2').map(s => <option key={s.key} value={s.key === 'ring1' ? 'ring' : s.key}>{s.key === 'ring1' ? '戒指（两格通用）' : s.name}</option>)}</select></label>}<label>数量<input aria-label="录入数量" type="number" min="1" max="2147483647" required value={quantity} onChange={e => setQuantity(e.target.value)}/></label></div>}
    onSave={(equipment, choices) => api(`/accounts/${data.accountId}/${target}`, 'POST', { request_id: requestId, equipment, choices, quantity: optionalInteger(quantity) })}/>;
}

function EditInventory({ data, target, item, requestId, run, pending, close, savedClose, onDirty }: ActionProps & { target: StockTarget; item: InventoryItem }) {
  const [quantity, setQuantity] = useState(String(item.quantity));
  const [baseline, setBaseline] = useState(item);
  const [latest, setLatest] = useState<InventoryItem | null>(null);
  const [verified,setVerified]=useState(false)
  return <EquipmentForm data={data} type={item.equipment.equipment_type} current={item.equipment} initialChoices={item.choices}
    allowCopy={false} lockSave={!!latest} run={guardQuantities(run,target,[baseline])} pending={pending} close={close} savedClose={savedClose} onDirty={onDirty}
    extraDirty={quantity !== String(item.quantity)} submitLabel="保存更正" success="装备配置已更正"
    leadingFields={<>
      <div className="equipment-copy"><span>此配置共 {baseline.quantity} 件</span><button type="button" disabled={pending} onClick={() => void run(async () => {
        const fresh = await api<{ warehouse: InventoryItem[]; drops: InventoryItem[] }>(`/accounts/${data.accountId}/daily?include_gaps=false`);
        const found = fresh[target].find(row => row.id === baseline.id);
        if (!found || !found.quantity) throw new Error('此记录已移除，请保留输入并返回核对最新列表');
        if(found.version===baseline.version){setLatest(null);setVerified(true);return}
        setVerified(false);setLatest(found);
      }, '', undefined, false)}>读取最新记录核对</button></div>
      {verified&&<small role="status">记录未变，可直接保存</small>}
      {latest && <div className="replacement-note">最新记录为 {latest.label} · {attributes(latest)} · {latest.equipment.name} {latest.equipment.note} · {latest.quantity} 件，{choiceSummary(latest.choices, latest.equipment.equipment_type === 'weapon')}。本次输入保留。
        <button type="button" disabled={pending} onClick={() => { setBaseline(latest); if(latest.quantity===1)setQuantity('1'); setLatest(null); }}>以此版本继续更正</button>
      </div>}
      {baseline.quantity>1&&<label>本次更正件数<input aria-label="本次更正件数" required type="number" min="1" max={baseline.quantity} value={quantity} onChange={e => setQuantity(e.target.value)}/></label>}
      {baseline.quantity>1&&<p className="hint">件数仅用于更正配置，余量保留原配置。</p>}
    </>}
    correction={{quantity:Number(quantity),baseline,items:data.daily![target]}}
    onSave={(equipment, choices) => api(`/accounts/${data.accountId}/${target}/${baseline.id}/edit`, 'POST', {
      request_id: requestId, expected_version: baseline.version, quantity: optionalInteger(quantity), equipment, choices,
    })}/>;
}

function InlineTransfer({children,close}:{children:React.ReactNode;close:()=>void}){
  const box=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const root=box.current!, previous=document.activeElement
    const locked:HTMLElement[]=[]
    for(let node:HTMLElement=root;node.parentElement&&node!==document.body;node=node.parentElement){
      for(const sibling of Array.from(node.parentElement.children))
        if(sibling!==node&&sibling instanceof HTMLElement&&!sibling.inert){sibling.inert=true;locked.push(sibling)}
    }
    root.scrollIntoView({block:'nearest'})
    root.querySelector('input')?.focus()
    return ()=>{locked.forEach(el=>el.inert=false);if(previous instanceof HTMLElement)previous.focus({preventScroll:true})}
  },[])
  return <div className="inline-transfer" role="dialog" aria-label="部分入库" ref={box} onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing&&!e.repeat&&!e.defaultPrevented){e.preventDefault();close()}}}>{children}</div>
}

function DropTransfer({ data, item, requestId, run, pending, close, savedClose, onDirty }: ActionProps & { item: InventoryItem }) {
  const [quantity, setQuantity] = useState('1');
  const [baseline, setBaseline] = useState(item);
  const [latest, setLatest] = useState<InventoryItem | null>(null);
  const [stock,setStock]=useState(()=>stockFor(data.daily!.warehouse,item))
  const [fresh,setFresh]=useState(stock)
  const [conflict,setConflict]=useState(false)
  const inStock=stock?.quantity??0;
  const amount=Number(quantity);
  useLayoutEffect(() => { onDirty(quantity !== '1'); return () => onDirty(false); }, [quantity, onDirty]);
  return <form onSubmit={e => { e.preventDefault(); if(latest||conflict)return; void guardQuantities(run,'drops',[item])(() => transfer(`/accounts/${item.account_id}/drops/${item.id}/transfer`, { request_id: requestId, expected_version: baseline.version, expected_stock:stock, quantity: optionalInteger(quantity) },[baseline],Number(quantity)).catch(err=>{
      if(err?.status===409)setConflict(true)
      throw err
    }), '已转入共享仓库，并扣减对应掉落数量', savedClose); }}><fieldset disabled={pending}>
    {conflict&&<b role="alert">记录已变化，请读取并采用最新版本后再转入。</b>}
    <button type="button" onClick={() => void run(async () => {
      const daily = await api<DailyData>(`/accounts/${item.account_id}/daily?include_gaps=false`);
      const current = daily.drops.find(row => row.id === item.id);
      if (!current) throw new Error('这条掉落已移除，输入保留，请核对后退出');
      setFresh(stockFor(daily.warehouse,current));setLatest(current);
    }, '', undefined, false)}>读取最新记录核对</button>
    {latest && <p className="replacement-note">最新掉落 {latest.label} · {attributes(latest)} × {latest.quantity} 件，仓库 {fresh?.quantity??0} 件；转入数量输入仍保留。
      <button type="button" onClick={() => { setBaseline(latest); setStock(fresh); setConflict(false); setLatest(null); }}>保留输入并采用最新版本</button></p>}
    <p className="hint">{data.matrix!.account.name} · {equipmentName(data, baseline.equipment.equipment_type)} · {baseline.label} · {attributes(baseline)} {extraInfo(baseline)}，本次记录 {baseline.quantity} 件。</p>
    {Number.isInteger(amount)&&amount>0&&amount<=baseline.quantity&&<p className="transfer-preview">掉落 {baseline.quantity} → {baseline.quantity-amount}　共享仓库 {inStock} → {inStock+amount}</p>}
    <label>实际获得的数量<input aria-label="实际获得的数量" required type="number" min="1" max={baseline.quantity} value={quantity} onChange={e => setQuantity(e.target.value)}/></label>
    <div className="dialog-actions"><button type="button" onClick={close}>取消</button><button aria-label="确认转入" disabled={!!latest||conflict} className="primary">确认转入 {quantity} 件</button></div>
  </fieldset></form>;
}
