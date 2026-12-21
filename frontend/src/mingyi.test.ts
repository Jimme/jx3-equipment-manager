import {describe,expect,it} from 'vitest';
import {decodeMingyi,groups,itemKey,matches,parseTable} from './mingyi';

const fields='nStrengthLevel=4,nStackNum=1,dwTabSubIndex=-1,nDurability=12,dwTabType=7,nQuality=4,dwItemFEAEnchantID=0,nPos=8,dwTabIndex=10,aDiamondEnchant={11,12},dwTemporaryEnchantID=0,dwPermanentEnchantID=0,nMaxStrengthLevel=6,nMaxDurability=12';
const valid='{{'+fields+'}}';
async function encode(text:string) {
  const stream=new Blob([text]).stream().pipeThrough(new CompressionStream('deflate'));
  const bytes=new Uint8Array(await new Response(stream).arrayBuffer());
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

describe('茗伊受限数据表',()=>{
  it('只认位置号，略过弹药和空位',async()=>{
    const {items,skipped}=await decodeMingyi(await encode('{{nPos=1},{'+fields+'},{'+fields.replace('nPos=8','nPos=23')+'}}'));
    expect(skipped).toEqual([1,23]);
    expect(items[0].aDiamondEnchant).toEqual([11,12]);
    expect(groups(items)).toEqual([{kind:7,ids:[10]}]);
    const detail={id:10,subtype:6,grade:8,name:'测试',socket:null,green:false,hint:''};
    expect(matches(items[0],detail)).toBe(true);
    expect(matches(items[0],{...detail,subtype:3})).toBe(false);
    expect(groups([{...items[0],dwTabSubIndex:1}])).toEqual([]);
    expect(itemKey(items[0])).not.toEqual(itemKey({...items[0],nPos:4}));
    expect(itemKey({...items[0],nPos:6})).toEqual(itemKey({...items[0],nPos:7}));
    expect(groups([0,1,2].map(nPos=>({...items[0],nPos,dwTabType:6,dwTabIndex:10+nPos}))))
      .toEqual([{kind:6,ids:[12]}]);
  });
  it('拒绝异常、重复、超限和可执行语法',()=>{
    for(const bad of ['{{nPos=8},{'+fields+'}}',valid+'x',valid.replace('11,12','1,2,3,4'),
      valid.replace('11,12','{}'), valid.replace('nPos=8','nPos=8,nPos=6'),valid.replace('nPos=8','nPos=1+7'),
      valid.replace('nPos=8','nPos=2147483648'),valid.replace('nPos=8','nPos=run()'),valid.replace('nPos=8','unknown=8')])
      expect(()=>parseTable(bad)).toThrow();
  });
  it('拒绝截断、解压膨胀及超长输入',async()=>{
    const code=await encode(valid);
    for(const bad of [code.slice(0,-4),'A'.repeat(16385),await encode('0'.repeat(65537)),code+'!',code+'AAAA'])
      await expect(decodeMingyi(bad)).rejects.toThrow();
  });
});
