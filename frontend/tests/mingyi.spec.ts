import { expect, test } from '@playwright/test';
import { deflateSync } from 'node:zlib';

function code(positions:number[],different=false) {
  const pieces=positions.map(pos=>{
    if(pos===1) return '{nPos=1}';
    const type=[0,2,23].includes(pos)?6:[5,6,7,9].includes(pos)?8:7;
    return '{nStrengthLevel=6,nStackNum=1,dwTabSubIndex=-1,nDurability=55,dwTabType='+type+
      ',nQuality=4,dwItemFEAEnchantID=0,nPos='+pos+',dwTabIndex='+(pos===7&&!different?106:100+pos)+
      ',aDiamondEnchant={},dwTemporaryEnchantID=0,dwPermanentEnchantID=123,nMaxStrengthLevel=6,nMaxDurability=55}';
  });
  return deflateSync('{'+pieces.join(',')+'}').toString('base64url');
}

test('茗伊码整套录入、缺值保护和重复导入',async({request,page})=>{
 const account=await (await request.post('/api/accounts',{data:{name:'整套测试'}})).json()
 await request.post('/api/accounts/'+account.id+'/characters',{data:{name:'整套角色'}})
 await page.goto('/')
 await page.getByLabel('游戏账号',{exact:true}).selectOption(account.id)
 const open=page.getByLabel('整套角色 导入茗伊配装码')
 const input=page.getByLabel('茗伊配装码',{exact:true})
 const valid=code(Array.from({length:13},(_,i)=>i))
 await open.click()
 const dialog = page.getByRole('dialog')
 const initial = (await dialog.boundingBox())!.width
 await input.fill(code([2,3,4]))
 await expect(page.getByRole('button',{name:/^导入到/})).toHaveCount(0)
 await input.fill(valid)
 await expect(dialog.locator('.out-grid')).toBeVisible()
 expect((await dialog.boundingBox())!.width).toBeGreaterThan(initial)
 await page.route('**/outfit/calculate', route=>route.abort(),{times:1})
 const hat=dialog.locator('.out-grid details').first()
 await dialog.getByText('定位首个待补').click()
 await hat.getByLabel('基础体质',{exact:true}).fill('500')
 await dialog.getByText('重试核对补值').click()
 await expect(hat.getByLabel('基础体质',{exact:true})).toHaveValue('500')
 await page.route('**/outfit/apply',r=>r.fulfill({status:409,json:{detail:'预览过期'}}),{times:1})
 await page.getByRole('button',{name:/^导入到/}).click()
 await dialog.getByText('重新预览',{exact:true}).click()
 await expect(hat.getByLabel('基础体质',{exact:true})).toHaveValue('500')
 await page.getByRole('button',{name:/^导入到/}).click()
 await expect(page.locator('.out-summary')).toBeVisible()
 await expect(page.locator('.out-summary')).not.toContainText(/\d+层/)
 await page.setViewportSize({width:360,height:740})
 await open.click()
 await input.fill(valid)
 await expect(page.getByText(/整套无变化/).first()).toBeVisible()
 await dialog.getByText('完成',{exact:true}).click()
 await expect(dialog).toHaveCount(0)
})
