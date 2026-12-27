import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { seed } from './whole'

async function setup(page:Page,request:APIRequestContext,name:string){
  const post=async(url:string,data:object)=>{
    const result=await request.post('/api/'+url,{data})
    expect(result.ok()).toBeTruthy()
    return result.json()
  }
  const cycle=await post('cycles',{name:name+'周期'})
  const a=await post('accounts',{name:name+'账号'})
  const path='accounts/'+a.id
  const c=await post(path+'/characters',{name:name+'甲'})
  const open=async()=>{
    await page.goto('/')
    await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id)
    await expect(page.locator('.role-column').first()).toBeVisible()
  }
  const dlg=page.getByRole('dialog')
  return {post,path,cycle,a,c,open,dlg,button:(name:string)=>page.getByRole('button',{name,exact:true}),
    tab:(name:string)=>dlg.getByRole('tab',{name,exact:true}),field:(name:string)=>dlg.getByLabel(name,{exact:true})}
}

test('周期参数保留金色、零和混搭，复制及跨页草稿受保护',async({page,request})=>{
  const {open,button,dlg,tab,field,cycle,post}=await setup(page,request,'参数复核')
  const other=await post('cycles',{name:'另一周期'})
  await open()
  await button('设置').click()
  await field('正在查看').selectOption(cycle.id)
  await field('金色小药一').fill('200')
  await field('选用金色小药一').check()
  await field('袖气').fill('0')
  await dlg.getByText('参考值',{exact:true}).click()
  await button('填入草稿').click()
  await expect(field('袖气')).toHaveValue('0')
  await expect(dlg.locator('.buff-sum')).toContainText('+505')
  await field('选用金色宴席').check()
  await expect(dlg.locator('.buff-sum')).toContainText('待补 宴席')
  await expect(dlg.locator('.buff-sum strong')).toHaveCount(0)
  await field('选用紫色宴席').check()
  page.once('dialog',d=>d.dismiss())
  await tab('副本进度').click()
  await button('保存体质与增益').click()
  await expect(button('保存体质与增益')).toBeDisabled()
  await field('正在查看').selectOption(other.id)
  await expect(field('袖气')).toHaveValue('')
  await field('正在查看').selectOption(cycle.id)
  await expect(field('选用金色小药一')).toBeChecked()
  await expect(field('金色小药一')).toHaveValue('200')
  expect((await (await request.get('/api/workspace')).json()).active_cycle_id).toBe(other.id)
  await tab('体质与增益').press('ArrowLeft')
  await button('＋ 新建周期').click()
  await dlg.getByLabel(/^复制/).check()
  for(let attempt=0;attempt<5;attempt++){
    let protectedClose=false
    page.once('dialog',async d=>{protectedClose=d.message().includes('未保存');await d.dismiss()})
    await page.keyboard.press('Escape')
    await expect.poll(()=>protectedClose).toBe(true)
    await expect(dlg.getByLabel(/^复制/)).toBeChecked()
  }
  await button('取消').click()
  await field('项链').check()
  await button('保存免孔设置').click()
  await expect(button('保存免孔设置')).toBeDisabled()
  await tab('体质与增益').click()
  await expect(field('袖气')).toHaveValue('0')
  for(const width of [1366,1093,390,360]){
    await page.setViewportSize({width,height:740})
    expect(await dlg.evaluate(d=>d.scrollWidth-d.clientWidth)).toBeLessThanOrEqual(1)
  }
})

test.describe('触屏掉落',()=>{
test.use({hasTouch:true})
test('更正配置、切换前保护、部分入库与减件互相隔离',async({page,request})=>{
  const {open,button,dlg,tab,field,cycle,post,path}=await setup(page,request,'掉落复核')
  const checkDropTargets=async()=>{
    expect(await page.locator('.stock-actions').first().evaluate(group=>{
      const boxes=Array.from(group.querySelectorAll('button'),el=>el.getBoundingClientRect())
      return boxes.every((box,i)=>i===0||boxes[i-1].right<=box.left)
    })).toBe(true)
  }
  const equipment={cycle_origin_id:cycle.id,actual_grade:1110,equipment_type:'hat',has_constitution_socket:true,green_stats_ok:true}
  await post(path+'/drops',{request_id:crypto.randomUUID(),equipment,quantity:3})
  await open()
  await button('添加库存').click()
  await expect(field('库存装备部位')).toHaveValue('')
  await button('取消').click()
  await checkDropTargets()
  await button('编辑帽子团本掉落配置1').tap()
  await field('本次更正件数').fill('1')
  await field('真实品级').fill('1220')
  await expect(dlg.locator('.buff-sum')).toContainText('1110+ × 2')
  page.once('dialog',d=>d.dismiss())
  await tab('入库').click()
  await expect(field('真实品级')).toHaveValue('1220')
  page.once('dialog',d=>d.accept())
  await tab('入库').click()
  await expect(dlg).toContainText('1110+')
  await expect(dlg.locator('.transfer-preview')).toContainText('共享仓库 0 → 1')
  await button('确认转入').click()
  await expect(dlg).toHaveCount(0)
  const daily=async()=> (await request.get('/api/'+path+'/daily')).json()
  expect((await daily()).warehouse[0].quantity).toBe(1)
  await checkDropTargets()
  await button('编辑帽子团本掉落配置1').click()
  await field('本次更正件数').fill('1')
  await field('真实品级').fill('1220')
  await button('保存更正').click()
  await expect(dlg).toHaveCount(0)
  expect((await daily()).drops.map((x:any)=>x.quantity)).toEqual([1,1])
  await button('编辑帽子共享仓库配置1').click()
  await tab('减少或删除').click()
  await button('删除库存').click()
  await page.locator('.confirm-risk button').first().click()
  await button('关闭').click()
  expect((await daily()).warehouse[0].quantity).toBe(1)
})

})

test('待补摘要、模拟、需求清单与资料库窄屏入口',async({page,request})=>{
  const {open,button,dlg,tab,a,c,post,path}=await setup(page,request,'查看复核')
  await seed(request,a.id,c.id)
  await post(path+'/characters',{name:'未录入乙'})
  await open()
  await page.setViewportSize({width:390,height:800})
  await button('查看复核甲 装备与体质').click()
  await expect(dlg.locator('.out-totals')).toContainText('尚无可汇总数据')
  await expect(dlg.locator('.out-totals')).not.toContainText('层 ·')
  await dlg.getByText('模拟消耗品',{exact:false}).click()
  await button('恢复常规').click()
  await button('关闭').click()
  await button('需求清单').click()
  await expect(dlg).toContainText('请填写有效品级')
  await dlg.getByLabel('统一 最低品级').fill('1110')
  await dlg.getByTitle('应用到已选角色').click()
  await expect(dlg).toContainText('模拟抵扣 仓库')
  await expect(dlg.getByLabel('待复制清单')).toHaveValue(/待核实/)
  await button('复制清单').click()
  await button('关闭').click()
  await button('数据与备份').click()
  await tab('个人装备资料库').click()
  await expect(dlg.locator('.outfit')).toContainText(/服务器 data|缓存未开启/)
  expect(await dlg.evaluate(d=>d.scrollWidth-d.clientWidth)).toBeLessThanOrEqual(1)
})

test('H14 读取失败重试，冲突不覆盖，保留草稿后主动保存',async({page,request})=>{
  const {open,button,field,cycle}=await setup(page,request,'重读参数')
  const path='/api/cycles/'+cycle.id+'/rules'
  await open()
  await page.route('**'+path,r=>r.fulfill({status:503,json:{detail:'暂时不可用'}}),{times:1})
  await button('设置').click()
  await field('正在查看').selectOption(cycle.id)
  await button('重读本周期').click()
  await field('袖气').fill('0')
  const original=await (await request.get(path)).json()
  original.rules.sleeve=11
  expect((await request.put(path,{data:{rules:original.rules,version:original.version}})).ok()).toBeTruthy()
  await button('保存体质与增益').click()
  await expect(page.getByText('袖气 11 → 0')).toBeVisible()
  await button('保留草稿，核对后再保存').click()
  expect((await (await request.get(path)).json()).rules.sleeve).toBe(11)
  const saved=page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==='PUT')
  await button('保存体质与增益').click()
  expect((await saved).ok()).toBeTruthy()
  await expect(button('保存体质与增益')).toBeDisabled()
  expect((await (await request.get(path)).json()).rules.sleeve).toBe(0)
})
