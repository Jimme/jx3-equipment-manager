const keys = ['nPos','dwTabType','dwTabIndex','dwTabSubIndex','nStrengthLevel','nMaxStrengthLevel',
  'nQuality','nStackNum','nDurability','nMaxDurability','dwItemFEAEnchantID','dwTemporaryEnchantID',
  'dwPermanentEnchantID'] as const;
export type Item = Record<typeof keys[number], number> & { aDiamondEnchant: number[] };
export type Detail = { amounts?:Record<string,number|null>; id:number; subtype:number; name:string; grade:number; hint:string; socket:boolean|null; green:boolean|null };
export const positions: Record<number, string> = {
  0:'weapon', 1:'weapon', 2:'ranged', 3:'chest', 4:'hat', 5:'necklace', 6:'ring', 7:'ring',
  8:'belt', 9:'pendant', 10:'legs', 11:'feet', 12:'wrist',
};
const subtypes: Record<string, number> = {
  weapon:0, ranged:1, chest:2, hat:3, necklace:4, ring:5, belt:6, pendant:7, legs:8, feet:9, wrist:10,
};
export function eligible(item: Item) {
  const slot = positions[item.nPos];
  const kind = ['weapon','ranged'].includes(slot) ? 6 : ['necklace','pendant','ring'].includes(slot) ? 8 : 7;
  return !!slot && item.dwTabType === kind && item.dwTabSubIndex === -1;
}
export function matches(item: Item, detail: Detail) {
  const slot = positions[item.nPos];
  return eligible(item) && item.dwTabIndex === detail.id && subtypes[slot] === detail.subtype &&
    !(slot === 'ring' && detail.socket === true);
}
export function itemKey(item: Item) {
  return [positions[item.nPos],item.dwTabType,item.dwTabIndex,item.dwTabSubIndex].join('/');
}
export function groups(items: Item[]) {
  const dual = items.filter(i=>positions[i.nPos]==='weapon').length>1;
  const candidates=items.filter(i=>eligible(i) && !(dual && positions[i.nPos]==='weapon'));
  return [7,6,8].map(kind => ({kind, ids:[...new Set(candidates.filter(i=>i.dwTabType===kind)
    .map(i=>i.dwTabIndex))]})).filter(group=>group.ids.length);
}

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error('配装码格式不支持或已损坏，请从茗伊装备统计重新导出。');
}

// Only the observed var2str grammar. No Lua evaluation or general purpose object parsing.
export function parseTable(text: string) {
  check(text.length <= 65536 && text.startsWith('{{') && text.endsWith('}}'));
  const rows = text.slice(2,-2).split('},{');
  check(rows.length <= 32);
  const seen = new Set<number>();
  const items: Item[] = [], skipped: number[] = [];
  for (const row of rows) {
    const values = new Map<string, number | number[]>();
    const pair = /([A-Za-z]+)=(-?\d{1,10}|\{(?:\d{1,10}(?:,\d{1,10}){0,2})?\})(,|$)/y;
    let start = 0;
    while (start < row.length) {
      const match = pair.exec(row);
      check(!!match && !values.has(match[1]));
      const [,key,raw] = match;
      if (key === 'aDiamondEnchant') {
        check(raw.startsWith('{'));
        const stones = raw === '{}' ? [] : raw.slice(1,-1).split(',').map(Number);
        check(stones.every(id=>id <= 2147483647));
        values.set(key, stones);
      } else {
        const n = Number(raw);
        check(keys.some(k=>k===key) && Number.isInteger(n) && n >= (key === 'dwTabSubIndex' ? -1 : 0) && n <= 2147483647);
        values.set(key,n);
      }
      start = pair.lastIndex;
      check(!match[3] || start < row.length);
    }
    const pos = values.get('nPos');
    check(typeof pos === 'number' && !seen.has(pos));
    seen.add(pos);
    if (values.size === 1) { skipped.push(pos); continue; }
    check(values.size === keys.length+1);
    const item = Object.fromEntries(values) as Item;
    if (!positions[pos] || !item.dwTabIndex || !item.dwTabType) skipped.push(pos);
    else items.push(item);
  }
  if (!items.length) throw new Error('没有可识别的穿戴，请核对角色和套装页。');
  return {items,skipped};
}

export async function decodeMingyi(input:string) {
  const code = input.trim();
  check(input.length <= 16384 && /^[A-Za-z0-9_-]+={0,2}$/.test(code) && code.length % 4 !== 1 &&
    (!code.includes('=') || code.length%4===0));
  if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持本地解压，请更新浏览器。');
  const binary = atobChecked(code);
  // Check the zlib envelope as well as the stream decoder, including trailing bytes.
  check(binary.length >= 6 && binary.charCodeAt(0) % 16 === 8);
  let text = '';
  try {
    const bytes = Uint8Array.from(binary,c=>c.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
    let size = 0, a = 1, b = 0;
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) { await reader.cancel(); check(false); }
      for (const byte of value) { a=(a+byte)%65521; b=(b+a)%65521; }
      text += decoder.decode(value,{stream:true});
    }
    text += decoder.decode();
    check(new DataView(bytes.buffer).getUint32(bytes.length-4) === b*65536+a);
  } catch {
    throw new Error('解压失败，请使用新版浏览器并复制完整的茗伊配装码。');
  }
  return parseTable(text);
}

function atobChecked(code:string) {
  const binary = atob(code.replace(/-/g,'+').replace(/_/g,'/'));
  check(btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'') === code.replace(/=+$/,''));
  return binary;
}
