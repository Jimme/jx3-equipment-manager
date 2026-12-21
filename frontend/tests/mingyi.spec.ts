import { expect, test } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import { fixtureSource } from './sourceFixture';

function code(positions:number[]) {
  const pieces=positions.map(pos=>{
    if(pos===1) return '{nPos=1}';
    const type=[0,2,23].includes(pos)?6:[5,6,7,9].includes(pos)?8:7;
    return '{nStrengthLevel=6,nStackNum=1,dwTabSubIndex=-1,nDurability=55,dwTabType='+type+
      ',nQuality=4,dwItemFEAEnchantID=0,nPos='+pos+',dwTabIndex='+(pos===7?106:100+pos)+
      ',aDiamondEnchant={},dwTemporaryEnchantID=0,dwPermanentEnchantID=123,nMaxStrengthLevel=6,nMaxDurability=55}';
  });
  return deflateSync('{'+pieces.join(',')+'}').toString('base64url');
}

test('离线导入拒绝损坏数据，保留未知属性和未选草稿，个人模板可补缺',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'导入离线测试'}})).json();
  const a=await (await request.post('/api/accounts',{data:{name:'离线测试账号'}})).json();
  const c=await (await request.post('/api/accounts/'+a.id+'/characters',{data:{name:'离线测试角色'}})).json();
  const source=await fixtureSource(request,cycle.id,321,'离线来源');
  const t=await (await request.post('/api/templates',{data:{source_id:source,equipment_type:'belt',
    name:'测试腰带',has_constitution_socket:false,green_stats_ok:true,note:'不复制',base_constitution_override:90}})).json();
  let external=0;
  page.on('request',req=>{if(req.url().includes('/catalog/lookup'))external++;});
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id);
  await page.getByRole('button',{name:'离线测试角色 批量录入装备'}).click();
  await page.getByLabel('帽子批量来源',{exact:true}).selectOption(source);
  page.once('dialog',prompt=>prompt.dismiss());
  await page.getByText('粘贴茗伊码',{exact:true}).click();
  await expect(page.getByLabel('帽子批量来源',{exact:true})).toHaveValue(source);
  page.once('dialog',prompt=>prompt.accept());
  await page.getByText('粘贴茗伊码',{exact:true}).click();
  const input=page.getByLabel('茗伊配装码');
  await input.fill('bad!');
  await page.getByText('解析配装码',{exact:true}).click();
  await expect(page.getByText(/配装码格式不支持/)).toBeVisible();
  await input.fill(code([8,4,1,23]));
  await page.getByText('解析配装码',{exact:true}).click();
  await expect(page.getByLabel('帽子导入体质孔')).toHaveValue('');
  await page.getByLabel('腰带导入处理').selectOption('new');
  await page.getByRole('button',{name:/预览导入/}).click();
  await expect(page.getByLabel('腰带个人模板')).toBeVisible();
  await page.getByLabel('腰带个人模板').selectOption(t.id);
  await expect(page.getByLabel('腰带导入体质孔')).toHaveValue('false');
  page.once('dialog',prompt=>prompt.accept());
  await page.getByText('重置候选',{exact:true}).click();
  await expect(page.getByLabel('腰带导入体质孔')).toHaveValue('');
  await expect(page.getByLabel('腰带导入来源')).toHaveValue('');
  await page.getByLabel('腰带个人模板').selectOption(t.id);
  await page.getByRole('button',{name:/预览导入/}).click();
  await expect(page.getByLabel('茗伊导入预览')).toContainText('测试腰带');
  await page.getByText('确认整批保存并备份').click();
  await expect(page.getByText('已处理',{exact:true})).toBeVisible();
  await expect(page.getByLabel('帽子导入绿字')).toHaveValue('');
  const matrix=await (await request.get('/api/accounts/'+a.id+'/matrix')).json();
  expect(matrix.cells[c.id].belt.equipment).toMatchObject({name:'测试腰带',note:'',base_constitution_override:null});
  expect(matrix.cells[c.id].belt.choices.enchant.state).toBe('unknown');
  expect(matrix.cells[c.id].hat.equipment).toBeNull();
  page.once('dialog',prompt=>prompt.accept());
  await page.getByText('换码',{exact:true}).click();
  await input.fill(code([8]));
  await page.getByText('解析配装码',{exact:true}).click();
  await page.getByLabel('腰带导入处理').selectOption('edit');
  await page.getByLabel('腰带导入来源').selectOption(source);
  await page.getByLabel('腰带导入体质孔').selectOption('true');
  await page.getByLabel('腰带导入绿字').selectOption('true');
  await page.getByRole('button',{name:/预览导入/}).click();
  await page.getByText('确认整批保存并备份').click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  const updated=await (await request.get('/api/accounts/'+a.id+'/matrix')).json();
  expect(updated.cells[c.id].belt.equipment).toMatchObject({name:'测试腰带',has_constitution_socket:true});
  expect(external).toBe(0);
});

test('魔盒模拟匹配，分组去重、独立戒指、同品换装与不重复写入',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'模拟查询测试'}})).json();
  const a=await (await request.post('/api/accounts',{data:{name:'查询测试账号'}})).json();
  const base='/api/accounts/'+a.id;
  const c=await (await request.post(base+'/characters',{data:{name:'查询测试角色'}})).json();
  const source=await fixtureSource(request,cycle.id,876,'模拟来源');
  const calls:number[][]=[];
  const subs=[0,0,1,2,3,4,5,5,6,7,8,9,10];
  const sample=code([4,3,12,8,10,11,5,9,6,7,0,1,2,23]);
  const leaked:string[]=[];
  page.on('request',r=>{if(r.postData()?.includes(sample)||r.url().includes(sample))leaked.push(r.url());});
  await page.route('**/api/catalog/status',r=>r.fulfill({json:{enabled:true}}));
  await page.route('**/api/catalog/lookup',async r=>{
    const q=r.request().postDataJSON();
    expect(Object.keys(q).sort()).toEqual(['ids','kind']);
    calls.push(q.ids);
    await r.fulfill({json:q.ids.map((id:number)=>({id,name:'模拟装'+id,grade:876,hint:'模拟',subtype:subs[id-100],
      socket:id!==106,green:true})).reverse()});
  });
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id);
  const open=async()=>{
    await page.getByRole('button',{name:'查询测试角色 批量录入装备'}).click();
    await page.getByText('粘贴茗伊码',{exact:true}).click();
    await expect(page.getByLabel(/使用剑三魔盒匹配/)).toBeChecked();
    await page.getByLabel('茗伊配装码').fill(sample);
    await page.getByText('解析配装码',{exact:true}).click();
    await expect(page.getByLabel('腰带导入来源')).toHaveValue(source);
  };
  await open();
  expect(calls.map(x=>x.length)).toEqual([6,2,3]);
  for(const [width,height] of [[390,844],[1366,768]]) {
    await page.setViewportSize({width,height});
    const dialog=page.getByRole('dialog');
    await expect(dialog.getByText('新增已核实空位')).toBeInViewport();
    expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
  }
  await page.setViewportSize({width:1440,height:900});
  await page.getByLabel('戒指1对应位置').selectOption('6');
  await page.getByLabel('戒指2对应位置').selectOption('7');
  await page.getByText('新增已核实空位').click();
  await page.getByRole('button',{name:/预览导入/}).click();
  await expect(page.getByLabel('茗伊导入预览')).toContainText('修改 12 个部位');
  await page.getByText('确认整批保存并备份').click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  const m=await (await request.get(base+'/matrix')).json();
  expect(m.cells[c.id].belt.equipment.name).toBe('模拟装108');
  await open();
  await page.getByLabel('腰带导入处理').selectOption('new');
  await page.getByRole('button',{name:/预览导入/}).click();
  await expect(page.getByLabel('茗伊导入预览')).toContainText('无需保存');
  await expect(page.getByText('确认整批保存并备份')).toBeDisabled();
  expect(leaked).toEqual([]);
});

test('只换腰带不继承附魔，缺项、分组填值和限流不阻断其他部位',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'换装测试周期'}})).json();
  const account=await (await request.post('/api/accounts',{data:{name:'换装备忘'}})).json();
  const base='/api/accounts/'+account.id;
  const c=await (await request.post(base+'/characters',{data:{name:'换装测试角色'}})).json();
  const previous=await fixtureSource(request,cycle.id,654,'兑换样例','兑');
  const source=await fixtureSource(request,cycle.id,654,'副本样例','副');
  const state=async()=> (await (await request.get(base+'/matrix')).json()).cells[c.id];
  const before=await state();
  const equipment={equipment_type:'belt',source_id:previous,name:'旧腰带',has_constitution_socket:true,green_stats_ok:false};
  const response=await request.put(base+'/characters/'+c.id+'/equipment/belt',{data:{
    expected_version:before.belt.version,equipment,choices:{enchant:{state:'configured',name:'示意附魔',constitution:12}}
  }});
  expect(response.ok(),await response.text()).toBeTruthy();
  const daily=async()=> (await request.get(base+'/daily?include_gaps=false')).json();
  const inventory=await daily();
  const kinds:number[]=[];
  await page.route('**/api/catalog/status',r=>r.fulfill({json:{enabled:true}}));
  await page.route('**/api/catalog/lookup',async r=>{
    const {kind}=r.request().postDataJSON();
    kinds.push(kind);
    if(kind!==7)return r.fulfill({status:429,json:{detail:'停止查询'}});
    return r.fulfill({json:[{id:108,name:'新腰带',grade:654,hint:'副本',subtype:6,socket:false,green:true},
      {id:104,name:'未核对帽子',grade:654,hint:'声望',subtype:3,socket:null,green:false}]});
  });
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(account.id);
  await page.getByRole('button',{name:'换装测试角色 批量录入装备'}).click();
  await page.getByText('粘贴茗伊码',{exact:true}).click();
  await page.getByLabel(/使用剑三魔盒匹配/).check();
  await page.getByLabel('茗伊配装码').fill(code([8,4,0,5]));
  await page.getByText('解析配装码',{exact:true}).click();
  await expect(page.getByLabel('腰带导入来源')).toHaveValue('');
  await page.getByLabel('选择填值范围').selectOption('654品 · 副本');
  await page.getByLabel('导入统一来源').selectOption(source);
  await page.getByRole('button',{name:/填入勾选行/}).click();
  await expect(page.getByLabel('腰带导入来源')).toHaveValue(source);
  await expect(page.getByLabel('腰带导入处理')).toHaveValue('keep');
  await expect(page.getByLabel('帽子导入来源')).toHaveValue('');
  await expect(page.getByLabel('帽子导入体质孔')).toHaveValue('');
  await page.getByLabel('腰带导入处理').selectOption('new');
  await page.getByRole('button',{name:/预览导入/}).click();
  const preview=page.getByLabel('茗伊导入预览');
  await expect(preview).toContainText('示意附魔');
  await expect(preview).toContainText('新腰带');
  await expect(preview).toContainText('修改 1 个部位');
  expect((await state()).belt.equipment.name).toBe('旧腰带');
  await page.getByText('确认整批保存并备份').click();
  await expect(page.getByText('已处理',{exact:true})).toBeVisible();
  const after=await state();
  expect(after.belt.equipment).toMatchObject({source_id:source,has_constitution_socket:false,green_stats_ok:true});
  expect(after.belt.choices.enchant.state).toBe('unknown');
  expect(after.hat).toEqual(before.hat);
  expect(await daily()).toEqual(inventory);
  expect(kinds).toEqual([7,6]);
});
