import { expect, test } from 'vitest';
import { allocate, characterLabels, requirements, matches, shareText, type Need, type Supply } from './wishlist';
import type { Data, InventoryItem, Template } from './types';

function need(id: string, socket=true, green=true, type='hat'): Need {
  return { id, character:id, name:id, grade:100, socket, showSocket:socket && type !== 'ring',
    green, type, slot:type, label:type === 'ring' ? '戒指' : '帽子' };
}
function stock(socket=true, green=true, quantity=1, type='hat', grade=100): Supply {
  const equipment = { actual_grade:grade, equipment_type:type, has_constitution_socket:socket, green_stats_ok:green } as Template;
  return { item:{ quantity, equipment } as InventoryItem, from:'仓库' };
}

test('达标条件同时适用于穿戴和库存，空位、豁免及同级四种组合', () => {
  const rule = need('甲');
  expect(matches(rule,null,true)).toBe(false);
  expect(matches(rule,stock(true,true,1,'hat',99).item.equipment,true)).toBe(false);
  for (const socket of [true,false]) for (const green of [true,false]) {
    const r = need('乙',socket,green);
    for (const has of [true,false]) for (const ok of [true,false]) {
      expect(matches(r,stock(has,ok).item.equipment,true)).toBe((!socket || has) && (!green || ok));
    }
  }
  const higher = stock(false,false,1,'hat',101);
  expect(allocate([rule],[higher],true).size).toBe(1);
  expect(allocate([rule],[higher],false).size).toBe(0);
  expect(matches(rule,{ ...stock(false).item.equipment, socket_applicable:false },true)).toBe(true);
});

test('严格优先、数量上限、稀缺配置重分配、不同部位隔离', () => {
  const a = need('甲',true,false), b = need('乙',false,true), c = need('丙');
  const both = stock(), hole = stock(true,false);
  expect(allocate([a,b,c],[both],true).get('丙')).toBe(both);
  expect(allocate([a,b],[both,hole],true).size).toBe(2);
  expect(allocate([a,b,c],[stock(true,true,2)],true).size).toBe(2);
  expect(allocate([a,b,c],[stock(true,true,1000000)],true).size).toBe(3);
  expect(allocate([a,b],[stock(true,true,1,'ring')],true).size).toBe(0);
  const more = stock(false,true);
  expect(allocate([a,{ ...a,id:'丁' },b],[both,more,hole],true).size).toBe(3);
});

test('戒指共享容量，格式保留不同条件，免孔与重名', () => {
  const left = need('甲',true,true,'ring'), right = { ...left, id:'右' };
  expect(allocate([left,right],[stock(false,true,1,'ring')],true).size).toBe(1);
  expect(shareText([left,right],'角色',false,true)).toBe('甲 ≥100 同品需双防加速：戒指×2');
  expect(shareText([need('甲'),left,right],'角色',false,true)).toBe('甲 ≥100 同品需体质孔+双防加速：帽子、戒指×2（免孔）');
  expect(shareText([left,right],'部位',true,true)).toBe('戒指：甲×2');
  expect(shareText([need('甲'),need('乙',false,false)],'合并',false,false).split('\n')).toHaveLength(2);
  const data = { matrix:{ characters:[{ name:'甲' },{ name:'甲' }] } } as Data;
  expect(characterLabels(data).map(p => p.name)).toEqual(['甲','甲（2）']);
});

test('已确定缺孔不会被未知绿字吞掉，只有未知才待判',()=>{
  const gear={actual_grade:100,green_stats_ok:null,has_constitution_socket:false,socket_applicable:true};
  const data={workspace:{cycles:[],slots:[{key:'hat',name:'帽子'}]},matrix:{characters:[{id:'c',name:'甲'}],cells:{c:{hat:{equipment:gear}}}}} as unknown as Data;
  const unknown:string[]=[];
  const check=()=>requirements(data,{c:{grade:100,socket:true,green:true}},true,unknown);
  expect(check()).toHaveLength(1);
  expect(unknown).toHaveLength(0);
  gear.has_constitution_socket=true;
  expect(check()).toHaveLength(0);
  expect(unknown).toHaveLength(1);
});

test('等效品级替代门槛，孔和绿字按同档与豁免判断',()=>{
  const e=stock(false,false,1,'weapon',75).item.equipment
  const n=need('甲',true,true,'weapon')
  for(const [grade,waive,ok] of [[120,true,true],[120,false,false],[100,true,false],[80,true,false]] as const){
    expect(matches(n,{...e,comparison_grade:grade,comparison_basis:'item'},waive)).toBe(ok)
  }
  expect(e.actual_grade).toBe(75)
})

test('候选品质缺失仅在会改变抵扣时影响结论',()=>{
  const e=stock(true,true,1,'pendant',75).item.equipment
  const n=need('甲',true,true,'pendant')
  expect(matches(n,{...e,comparison_basis:'pending',possible_grades:[75,120]},true)).toBe(false)
  expect(matches(n,{...e,comparison_basis:'pending',possible_grades:[105,120]},true)).toBe(true)
})
