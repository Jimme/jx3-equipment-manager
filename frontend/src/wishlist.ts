import {comparePendant,exemption} from './Pendant'
import type { Data, InventoryItem, Template } from './types';

export type Rule = { grade: number; socket: boolean; green: boolean };
export type Need = Rule & {
  id: string; character: string; name: string; slot: string; label: string; type: string;
  showSocket: boolean; current?:Template; cycle?:string;
};
export type Supply = { item: InventoryItem; from: string };
export type Format = '角色' | '部位' | '合并';

function verdict(rule:Rule,e:Template|null,waive:boolean,cycle?:string):boolean|null{
 if(!e)return false
 const exempt=exemption(e,cycle)
 const values=[...(rule.green?[e.green_stats_ok]:[]),...(rule.socket&&e.equipment_type!=='ring'&&e.socket_applicable!==false?[e.has_constitution_socket]:[])]
 const attrs=values.includes(false)?false:values.some(v=>v==null)?null:true
 const normal=e.actual_grade==null?null:e.actual_grade<rule.grade?false:waive&&e.actual_grade>rule.grade?true:attrs
 return exempt===true?attrs:exempt===null&&normal!==attrs?null:normal
}

export function matches(rule:Rule,e:Template|null,waive:boolean){
 return verdict(rule,e,waive,(rule as Need).cycle)===true
}

export function characterLabels(data: Data) {
  const names = new Set<string>();
  return data.matrix!.characters.map(c => {
    let name = c.name;
    for (let i = 2; names.has(name); i++) name = c.name + '（' + i + '）';
    names.add(name);
    return { id: c.id, name, imported:c.imported!==false };
  });
}

export function requirements(data: Data, rules: Record<string, Rule>, waive: boolean, unknown?:string[],pending?:Set<string>) {
  const needs: Need[] = [];
  const cycle = data.workspace.cycles.find(c => c.id === data.cycleId);
  for (const { id, name, imported } of characterLabels(data)) {
    const rule = rules[id];
    if (!rule) continue;
    if (!imported) {
      unknown?.push(name+'未导入')
      continue
    }
    for (const slot of data.workspace.slots) {
      const e = data.matrix!.cells[id][slot.key].equipment;
      const ok=verdict(rule,e,waive,data.cycleId)
      if(ok==null){
        pending?.add(id)
        unknown?.push(name+'·'+slot.name)
        continue
      }
      if (ok) continue;
      const type = slot.key.startsWith('ring') ? 'ring' : slot.key;
      needs.push({ ...rule, ...(type==="pendant"?{current:e??undefined,cycle:data.cycleId}:{}), id: id + '/' + slot.key, character: id, name, type, slot: slot.name,
        label: type === 'ring' ? '戒指' : slot.name,
        showSocket: rule.socket && type !== 'ring' && !cycle?.socket_exempt_types.split(',').includes(type) });
    }
  }
  return needs;
}

// Capacitated matching. Reassign an earlier match only if it gets a replacement.
// Never expand a stack into individual units, even for very large quantities.
export function assess(n:Need,item:InventoryItem,waive:boolean,stone?:number){
  const e=item.equipment
  const ok=verdict(n,e,waive,n.cycle)
  const result=ok===true&&n.current?comparePendant(n.current,item,n.socket,n.green,stone):null
  let reason=''
  if(ok===null)reason='待核实 · 品级、归属或属性未确认'
  else if(!ok){
    const exempt=exemption(e,n.cycle)
    const issues=[
      exempt===false&&e.actual_grade<n.grade&&'品级不足',
      n.socket&&e.socket_applicable!==false&&e.equipment_type!=='ring'&&e.has_constitution_socket===false&&'缺体质孔',
      n.green&&e.green_stats_ok===false&&'绿字未达标'
    ].filter(Boolean)
    reason=issues.join('、')||'未达标'
  }else if(result&&!result.better)reason=result.result+' · '+result.text
  const delta=result&&'delta' in result?result.delta:undefined
  const summary=(exemption(e,n.cycle)?'本期橙坠':e.actual_grade+' 品')+' · 满足所选标准'+(delta==null?'':' · 同养成体质 '+(delta>0?'+':'')+delta)
  return {pending:ok===null||result?.result==='待核实',accepted:ok===true&&(!result||result.better),reason,summary,delta,stone:!!result&&'needsStone' in result&&result.needsStone}
}

export function allocate(needs: Need[], supplies: Supply[], waive: boolean, stones:Record<string,string>={},evaluate?:(n:Need,item:InventoryItem)=>boolean) {
  const byType = new Map<string, Supply[]>();
  for (const supply of supplies) {
    const type = supply.item.equipment.equipment_type;
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type)!.push(supply);
  }
  const choices = new Map(needs.map(n => [n, (byType.get(n.type) ?? []).filter(s => evaluate
    ? evaluate(n,s.item)
    : matches(n,s.item.equipment,waive)&&(!n.current||(comparePendant(n.current,s.item,n.socket,n.green,Number(stones[n.character])||undefined)?.better??true)))]))
  const occupants = new Map<Supply, Need[]>(supplies.map(s => [s, []]));
  function place(n: Need, seen: Set<Supply>): boolean {
    const options = choices.get(n)!;
    const free = options.find(s => !seen.has(s) && occupants.get(s)!.length < s.item.quantity);
    if (free) {
      occupants.get(free)!.push(n);
      return true;
    }
    for (const s of options) {
      if (seen.has(s)) continue;
      seen.add(s);
      const list = occupants.get(s)!;
      const i = list.findIndex(previous => place(previous, seen));
      if (i >= 0) {
        list[i] = n;
        return true;
      }
    }
    return false;
  }
  const strict = (n: Need) => Number(n.showSocket) + Number(n.green);
  const order = [...needs].sort((a,b) => b.grade - a.grade || strict(b) - strict(a) ||
    choices.get(a)!.length - choices.get(b)!.length);
  for (const n of order) place(n, new Set());
  const result = new Map<string, Supply>();
  for (const [s, list] of occupants) for (const n of list) result.set(n.id, s);
  return result;
}

export function shareText(needs: Need[], format: Format, short: boolean, waive: boolean) {
  const sharedSocket = new Set(format === '角色' && !short ? needs.filter(n => n.showSocket).map(n => n.character) : []);
  const groups = new Map<string, Map<string, number>>();
  for (const n of needs) {
    const conditions = [(n.showSocket || n.type!=='pendant'&&sharedSocket.has(n.character)) && '体质孔', n.green && '双防加速'].filter(Boolean).join('+');
    const rule = '≥' + n.grade + (conditions ? (waive ? ' 同品需' : ' 需') + conditions : '');
    const prefix = format === '角色' ? n.name : format === '部位' ? n.label : '';
    const pendant=n.type==='pendant'
    const extra=pendant?'（或本期橙坠'+(conditions?'，橙坠需'+conditions:'')+(n.current?.worn?.quality==='orange'?'，核对同养成体质':'')+'）':''
    const key = [prefix, (!short || format === '合并'||pendant) && rule+extra].filter(Boolean).join(' ');
    if (!groups.has(key)) groups.set(key, new Map());
    const counts = groups.get(key)!;
    const item = format === '部位' ? n.name : n.label + (n.type!=='pendant' && !n.showSocket && sharedSocket.has(n.character) ? '（免孔）' : '');
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return Array.from(groups, ([key, counts]) => key + '：' + Array.from(counts, ([item, qty]) =>
    item.replace(/（免孔）$/, '') + (qty > 1 ? '×' + qty : '') + (item.endsWith('（免孔）') ? '（免孔）' : '')).join('、')).join(short ? '；' : '\n');
}
