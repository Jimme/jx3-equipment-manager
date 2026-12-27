import {test,expect,type Page} from '@playwright/test'
import {seed} from './whole'

function button(page:Page,name:string){return page.getByRole('button',{name,exact:true}).first()}
async function setup(page:Page){
 const request=page.request
 const post=async(path:string,name:string)=>(await request.post('/api/'+path,{data:{name}})).json()
 const a=await post('accounts','复核'+Date.now()),c=await post('cycles','周期'+Date.now())
 const role=await post('accounts/'+a.id+'/characters','腰坠甲')
 await seed(request,a.id,role.id)
 await page.goto('/')
 await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id)
 return {d:page.getByRole('dialog'),a,c,role}
}

test('新增和更正时非法数值不会卸载表单，且不写入',async({page})=>{
 const errors:string[]=[]
 page.on('pageerror',e=>errors.push(e.message))
 const {d}=await setup(page)
 for(const action of ['记录掉落','添加库存']){
  await button(page,action).click()
  await d.getByLabel('库存装备部位').selectOption('weapon')
  await d.getByLabel('真实品级').fill('1220')
  await button(page,action==='记录掉落'?'保存掉落':'保存库存').click()
  await expect(d).toHaveCount(0)
 }
 await button(page,'记录掉落').click()
 await d.getByLabel('库存装备部位').selectOption('weapon')
 await d.getByLabel('真实品级').fill('1220')
 for(const field of ['附魔','五彩石']){
  if(field==='五彩石'){
   await button(page,'共享仓库').click()
   await page.locator('.stock-detail .row-more summary').first().click()
   await page.locator('.stock-detail').getByText('编辑',{exact:true}).click()
  }
  await d.getByText('更多信息',{exact:true}).click()
  await d.getByLabel(field,{exact:true}).selectOption('configured')
  for(const v of ['-1','1.5','2147483648']){
   await d.getByLabel(field+'体质贡献').fill(v)
   await expect(d.getByRole('alert')).toContainText('非负整数')
  }
  await d.getByLabel(field+'体质贡献').fill('0')
  await expect(d.getByRole('alert')).toHaveCount(0)
  page.once('dialog',x=>x.accept())
  await button(page,'取消').click()
 }
 expect(errors).toEqual([])
})

test('恢复响应丢失后跨关闭和刷新核对，原操作仅提交一次',async({page})=>{
 await setup(page)
 await page.request.post('/api/data/backups')
 await page.request.post('/api/accounts',{data:{name:'差异'+Date.now()}})
 let submissions=0
 await page.route('**/data/changes/*/apply',async r=>{submissions++;await r.abort()})
 await button(page,'数据与备份').click()
 await button(page,'预览恢复').click()
 await page.getByLabel('确认整体替换工作空间').check()
 await button(page,'确认替换并备份').click()
 await expect(button(page,'核对替换结果')).toBeVisible()
 await button(page,'关闭').click()
 await page.reload()
 await button(page,'数据与备份').click()
 await expect(button(page,'预览恢复')).toHaveCount(0)
 await button(page,'核对替换结果').click()
 await expect(page.getByRole('dialog')).toContainText('上次替换未执行')
 expect(submissions).toBe(1)
})

test('腰坠确认归属，新增比较资料后查看单件差值',async({page})=>{
 const {d,c}=await setup(page)
 await button(page,'腰坠甲 装备与体质').click()
 const box=d.locator('#outfit-pendant')
 await box.locator('summary').first().click()
 await box.getByLabel('腰坠品质').selectOption('orange')
 await box.getByLabel('核实所属周期').selectOption(c.id)
 await box.getByLabel('基础体质').fill('100')
 await box.getByRole('button',{name:'无体质孔'}).click()
 await button(page,'保存资料').click()
 await expect(d).toHaveCount(0)
 await button(page,'添加库存').click()
 await d.getByLabel('库存装备部位').selectOption('pendant')
 await d.getByLabel('真实品级').fill('100')
 await d.getByText('无',{exact:true}).click()
 await d.getByText('更多信息',{exact:true}).click()
 await d.getByLabel('白字基础体质').fill('110')
 await d.getByLabel('品质',{exact:true}).selectOption('normal')
 await d.getByLabel('精炼上限').fill('6')
 await d.getByLabel('真实品级').fill('111')
 await expect(button(page,'保存库存')).toBeDisabled()
 await d.getByLabel('真实品级').fill('100')
 await expect(d.getByLabel('白字基础体质')).toHaveValue('110')
 await d.getByLabel('精炼等级',{exact:true}).fill('0')
 await d.getByLabel('该级体质增量').fill('3')
 await expect(button(page,'保存库存')).toBeDisabled()
 await d.getByLabel('该级体质增量').fill('0')
 await button(page,'保存库存').click()
 await expect(d).toHaveCount(0)
 await button(page,'腰坠甲 装备与体质').click()
 await box.locator('summary').first().click()
 await box.locator('.pendant-compare > summary').click()
 await box.locator('.pendant-choice summary').click()
 await expect(box).toContainText('基础 100→110')
 for(const width of [1920,1366,1093,768,390,360]){
   await page.setViewportSize({width,height:740})
   await expect.poll(()=>d.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
   await expect(box.locator('.pendant-compare > summary')).not.toHaveCSS('display','grid')
   if(width===360||width===1366)await box.locator('.pendant-compare').screenshot({path:'../.tools/screenshots/pendant35-'+width+'.png'})
 }
 await button(page,'核对仓库这件腰坠').click()
 await expect(d.getByLabel('真实品级')).toHaveValue('100')
})

test('历史列表过期时不可恢复，恢复预览不遮挡表格，下载重试不重复创建',async({page})=>{
 const {d}=await setup(page)
 await button(page,'数据与备份').click()
 let count=0
 page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/api/data/backups'))count++})
 await page.route('**/data/backups/*',r=>r.abort(),{times:1})
 await button(page,'备份并下载数据库').click()
 await button(page,'重新下载这份备份').click()
 await expect(button(page,'重新下载这份备份')).toHaveCount(0)
 expect(count).toBe(1)
 await page.route('**/data/backups',r=>r.abort(),{times:1})
 await button(page,'刷新备份列表').click()
 await expect(d).toContainText('列表可能已过期')
 await expect(button(page,'预览恢复')).toBeDisabled()
 await button(page,'刷新备份列表').click()
 await page.request.post('/api/accounts',{data:{name:'恢复影响'+Date.now()}})
 await button(page,'预览恢复').click()
 await expect(d.locator('.restore-impact')).toContainText('删除涉及')
 for(const width of [1366,360]){
   await page.setViewportSize({width,height:700})
   expect(await d.evaluate(el=>el.querySelector('.restore-scroll')!.getBoundingClientRect().bottom<=el.querySelector('.restore-actions')!.getBoundingClientRect().top+1)).toBeTruthy()
 }
})
