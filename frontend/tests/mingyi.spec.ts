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

test('离线导入拒绝损坏数据，保留未知属性和未选草稿，个人模板可补缺',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'导入离线测试'}})).json();
  const a=await (await request.post('/api/accounts',{data:{name:'离线测试账号'}})).json();
  const c=await (await request.post('/api/accounts/'+a.id+'/characters',{data:{name:'离线测试角色'}})).json();
  const source=String(321);
  const t=await (await request.post('/api/templates',{data:{cycle_origin_id:cycle.id,actual_grade:Number(source),equipment_type:'belt',
    name:'测试腰带',has_constitution_socket:false,green_stats_ok:true,note:'不复制',base_constitution_override:90}})).json();
  let external=0;
  page.on('request',req=>{if(req.url().includes('/catalog/lookup'))external++;});
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id);
  await page.getByRole('button',{name:'离线测试角色 批量录入装备'}).click();
  await page.getByLabel('帽子批量品级',{exact:true}).fill(source);
  page.once('dialog',prompt=>prompt.dismiss());
  await page.getByText('粘贴茗伊码',{exact:true}).click();
  await expect(page.getByLabel('帽子批量品级',{exact:true})).toHaveValue(source);
  page.once('dialog',prompt=>prompt.accept());
  await page.getByText('粘贴茗伊码',{exact:true}).click();
  const input=page.getByRole('textbox',{name:'茗伊配装码'});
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
  await expect(page.getByLabel('腰带导入品级')).toHaveValue('');
  await page.getByLabel('腰带个人模板').selectOption(t.id);
  await page.getByRole('button',{name:/预览导入/}).click();
  await expect(page.getByLabel('茗伊导入预览')).toContainText('测试腰带');
  await page.getByText('确认整批保存并备份').click();
  await expect(page.getByText('已处理',{exact:true})).toBeVisible();
  await expect(page.getByText('完成并返回',{exact:true})).toBeInViewport();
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
  await page.getByLabel('腰带导入品级').fill(source);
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
  const source=String(876);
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
    await page.getByRole('textbox',{name:'茗伊配装码'}).fill(sample);
    await page.getByText('解析配装码',{exact:true}).click();
    await expect(page.getByLabel('茗伊装备导入')).toBeVisible();
  };
  await open();
  await expect(page.getByLabel('腰带导入品级')).toHaveValue(source);
  expect(calls.map(x=>x.length)).toEqual([6,2,3]);
  for(const [width,height] of [[390,844],[1366,768]]) {
    await page.setViewportSize({width,height});
    const dialog=page.getByRole('dialog');
    await expect(dialog.getByRole('button',{name:/预览导入/})).toBeInViewport();
    expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
  }
  await page.setViewportSize({width:1440,height:900});
  await page.getByRole('button',{name:/预览导入/}).click();
  await expect(page.getByLabel('茗伊导入预览')).toContainText('修改 12 个部位');
  await page.getByText('确认整批保存并备份').click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  const m=await (await request.get(base+'/matrix')).json();
  expect(m.cells[c.id].belt.equipment.name).toBe('模拟装108');
  await open();
  await expect(page.getByText('穿戴无变化，无需保存')).toBeVisible();
  await page.getByText('展开未变化项').click();
  await page.getByLabel('腰带导入处理').selectOption('new');
  await page.getByRole('button',{name:/预览导入/}).click();
  await expect(page.getByLabel('茗伊导入预览')).toContainText('无需保存');
  await expect(page.getByText('确认整批保存并备份')).toBeDisabled();
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.getByRole('button',{name:'操作记录',exact:true}).click();
  const first=page.locator('.history-list li').first();
  await first.getByText('撤销并恢复').click();
  await page.getByRole('button',{name:'确认恢复'}).click();
  await expect(first.getByText('已撤销',{exact:true})).toBeVisible();
  const restored=await (await request.get(base+'/matrix')).json();
  expect(restored.cells[c.id].belt.equipment).toBeNull();
  expect(leaked).toEqual([]);
});

test('只换腰带不继承附魔，缺项、多途径和限流不阻断其他部位',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'换装测试周期'}})).json();
  const account=await (await request.post('/api/accounts',{data:{name:'换装备忘'}})).json();
  const base='/api/accounts/'+account.id;
  const c=await (await request.post(base+'/characters',{data:{name:'换装测试角色'}})).json();
  const previous=String(654);
  const source=String(654);
  const state=async()=> (await (await request.get(base+'/matrix')).json()).cells[c.id];
  const before=await state();
  const equipment={equipment_type:'belt',cycle_origin_id:cycle.id,actual_grade:Number(previous),name:'旧腰带',has_constitution_socket:true,green_stats_ok:false};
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
  await page.getByRole('textbox',{name:'茗伊配装码'}).fill(code([8,4,0,5]));
  await page.getByText('解析配装码',{exact:true}).click();
  await expect(page.getByLabel('腰带导入品级')).toHaveValue(source);
  await expect(page.getByLabel('腰带导入处理')).toHaveValue('new');
  await expect(page.getByLabel('帽子导入处理')).toHaveValue('keep');
  await expect(page.getByLabel('帽子导入体质孔')).toHaveValue('');
  for(const name of ['武器','项链']) {const action=page.getByLabel(name+'导入处理');if(await action.count() && await action.inputValue()!=='keep'){page.once('dialog',d=>d.accept());await action.selectOption('skip');}}
  await page.getByRole('button',{name:/预览导入/}).click();
  const preview=page.getByLabel('茗伊导入预览');
  await expect(preview).toContainText('示意附魔');
  await expect(preview).toContainText('新腰带');
  await expect(preview).toContainText('修改 1 个部位');
  expect((await state()).belt.equipment.name).toBe('旧腰带');
  await page.getByText('确认整批保存并备份').click();
  await expect(page.getByText('已处理',{exact:true})).toBeVisible();
  await expect(page.getByText('完成并返回',{exact:true})).toBeInViewport();
  const after=await state();
  expect(after.belt.equipment).toMatchObject({cycle_origin_id:cycle.id,actual_grade:Number(source),has_constitution_socket:false,green_stats_ok:true});
  expect(after.belt.choices.enchant.state).toBe('unknown');
  expect(after.hat).toEqual(before.hat);
  expect(await daily()).toEqual(inventory);
  expect(kinds).toEqual([7,6]);
});

test('直接导入、自动配对不同戒指、缺资料补录与降品提醒',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'导入复核'}})).json();
  const acc=await (await request.post('/api/accounts',{data:{name:'角色核对'}})).json();
  const base='/api/accounts/'+acc.id;
  const role=await (await request.post(base+'/characters',{data:{name:'核对目标'}})).json();
  await request.put(base+'/characters/'+role.id+'/equipment/hat',{data:{expected_version:0,equipment:{
    equipment_type:'hat',actual_grade:1100,cycle_origin_id:cycle.id,has_constitution_socket:true,green_stats_ok:true}}});
  await page.route('**/api/catalog/status',r=>r.fulfill({json:{enabled:true}}));
  await page.route('**/api/catalog/lookup',r=>r.fulfill({json:r.request().postDataJSON().ids.filter((id:number)=>id!==107).map((id:number)=>({
    id,name:'样本'+id,grade:900,hint:'',subtype:id===104?3:5,socket:false,green:true
  }))}));
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(acc.id);
  await page.getByRole('button',{name:'核对目标 导入茗伊配装码'}).click();
  await page.getByRole('textbox',{name:'茗伊配装码'}).fill(code([4,6,7],true));
  await page.getByText('解析配装码',{exact:true}).click();
  await expect(page.getByLabel(/戒指[12]对应位置/)).toHaveCount(0);
  await expect(page.getByLabel('戒指1导入处理')).toHaveValue('new');
  await expect(page.getByLabel('戒指2导入处理')).toHaveValue('keep');
  await page.setViewportSize({width:390,height:844});
  await page.getByLabel('戒指2导入品级').fill('950');
  await page.getByLabel('戒指2导入绿字').selectOption('false');
  await page.getByRole('button',{name:'采用',exact:true}).click();
  const preview=page.getByRole('button',{name:'预览导入 (3)'});
  await expect(preview).toBeInViewport();
  expect(await page.locator('.my-import .batch-scroll').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(2);
  await preview.click();
  await expect(page.getByRole('alert')).toContainText('1100 → 900');
  await expect(page.getByText('确认整批保存并备份')).toBeInViewport();
  await page.getByText('返回修改').click();
  await expect(page.getByLabel('戒指2导入品级')).toHaveValue('950');
  const current=(await (await request.get(base+'/matrix')).json()).cells[role.id];
  expect(current.hat.equipment.actual_grade).toBe(1100);
  expect(current.ring2.equipment).toBeNull();

  page.once('dialog',d=>d.accept());
  await page.getByText('换码',{exact:true}).click();
  await page.route('**/api/catalog/lookup',r=>r.fulfill({json:[
    {id:104,name:'同品帽子',grade:1100,hint:'',subtype:3,socket:true,green:true}
  ]}));
  await page.getByRole('textbox',{name:'茗伊配装码'}).fill(code([4]));
  await page.getByText('解析配装码',{exact:true}).click();
  await expect(page.getByLabel('帽子导入处理')).toHaveValue('keep');
  await expect(page.getByRole('button',{name:/预览导入/})).toBeDisabled();
  await page.getByText('选同件或换新',{exact:true}).click();
  await expect(page.getByLabel('帽子导入处理')).toBeFocused();
  await page.getByLabel('帽子导入处理').selectOption('edit');
  await page.getByRole('button',{name:'预览导入 (1)'}).click();
  await expect(page.getByLabel('茗伊导入预览')).toContainText('同品帽子');
  await expect(page.getByLabel('茗伊导入预览')).toContainText('本次不改动');
  await expect(page.getByText(/件品级降低/)).toHaveCount(0);
});

test('戒指组忽略顺序，单枚有歧义才选格，换新不影响另一枚附魔',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'戒指周期'}})).json();
  const acc=await (await request.post('/api/accounts',{data:{name:'戒指账号'}})).json();
  const base='/api/accounts/'+acc.id;
  const c=await (await request.post(base+'/characters',{data:{name:'戒指测试'}})).json();
  const state=async()=> (await (await request.get(base+'/matrix')).json()).cells[c.id];
  for(const [index,name] of ['甲','乙'].entries()){
    const result=await request.put(base+'/characters/'+c.id+'/equipment/ring'+(index+1),{data:{
      expected_version:0,equipment:{equipment_type:'ring',cycle_origin_id:cycle.id,actual_grade:800,
        name,note:name+'备注',has_constitution_socket:false,green_stats_ok:true},
      choices:{enchant:{state:'configured',name:name+'附魔',constitution:12}}
    }});
    expect(result.ok(),await result.text()).toBeTruthy();
  }
  const before=await state();
  await page.route('**/api/catalog/status',r=>r.fulfill({json:{enabled:true}}));
  let names:string[]=[];
  await page.route('**/api/catalog/lookup',r=>r.fulfill({json:names.map((name,i)=>({
    id:106+i,name,grade:800,hint:'',subtype:5,socket:false,green:true
  }))}));
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(acc.id);
  page.on('dialog',async d=>{
    expect(d.message()).toContain('放弃本次导入草稿');
    await d.accept();
  });
  const parse=async(...items:string[])=>{
    names=items;
    if(await page.getByText('换码',{exact:true}).count()){
      await page.getByText('换码',{exact:true}).click();
    }else await page.getByRole('button',{name:'戒指测试 导入茗伊配装码'}).click();
    await page.getByRole('textbox',{name:'茗伊配装码'}).fill(code(items.length===2?[6,7]:[6],true));
    await page.getByText('解析配装码',{exact:true}).click();
    await expect(page.getByLabel('茗伊装备导入')).toBeVisible();
  };
  await parse('乙','甲');
  await expect(page.getByText('穿戴无变化，无需保存')).toBeVisible();
  await expect(page.getByRole('button',{name:/预览导入/})).toBeDisabled();
  await parse('乙');
  await expect(page.getByText('穿戴无变化，无需保存')).toBeVisible();
  await parse('丙');
  await expect(page.getByRole('button',{name:/预览导入/})).toBeDisabled();
  await page.getByLabel('戒指2对应位置').selectOption('6');
  await expect(page.getByLabel('戒指2导入处理')).toHaveValue('new');
  await parse('丙','丁');
  await expect(page.getByRole('button',{name:'预览导入 (2)'})).toBeEnabled();
  await parse('丙','甲');
  await expect(page.getByLabel(/戒指[12]对应位置/)).toHaveCount(0);
  await page.getByRole('button',{name:'预览导入 (1)'}).click();
  await page.getByText('确认整批保存并备份').click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  const after=await state();
  expect(after.ring1).toEqual(before.ring1);
  expect(after.ring2.equipment.name).toBe('丙');
  expect(after.ring2.choices.enchant.state).toBe('unknown');
  await parse('丙','甲');
  await expect(page.getByText('穿戴无变化，无需保存')).toBeVisible();
});

test('异名跨品纠正不静默带入旧覆盖，撤回跳过保留草稿',async({page,request})=>{
  const cycle=await (await request.post('/api/cycles',{data:{name:'异名纠正周期'}})).json();
  const a=await (await request.post('/api/accounts',{data:{name:'异名纠正账号'}})).json();
  const base='/api/accounts/'+a.id;
  const c=await (await request.post(base+'/characters',{data:{name:'纠正角色'}})).json();
  const equipment={cycle_origin_id:cycle.id,actual_grade:950,name:'旧帽',equipment_type:'hat',
    has_constitution_socket:true,green_stats_ok:true,base_constitution_override:123};
  expect((await request.put(base+'/characters/'+c.id+'/equipment/hat',{data:{equipment,expected_version:0}})).ok()).toBeTruthy();
  await page.route('**/api/catalog/status',r=>r.fulfill({json:{enabled:true}}));
  await page.route('**/api/catalog/lookup',r=>r.fulfill({json:[{id:104,name:'新帽',grade:1110,hint:'',subtype:3,socket:true,green:true}]}));
  const btn=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(a.id);
  await btn('纠正角色 导入茗伊配装码').click();
  await page.getByRole('textbox',{name:'茗伊配装码'}).fill(code([4,8]));
  await btn('解析配装码').click();
  const action=page.getByLabel('帽子导入处理');
  await action.selectOption('edit');
  await btn('帽子详情').click();
  const override=page.getByLabel('体质覆盖',{exact:true});
  await expect(override).toHaveValue('');
  await page.getByLabel('沿用体质 123').check();
  await action.selectOption('skip');
  await btn('撤回跳过').click();
  await expect(override).toHaveValue('123');
  await page.getByLabel('帽子导入品级').fill('1111');
  await expect(override).toHaveValue('');
  await btn('预览导入 (1)').click();
  await btn('确认整批保存并备份').click();
  await expect(page.getByText('已保存 1 格')).toBeVisible();
  const m=await (await request.get(base+'/matrix')).json();
  expect(m.cells[c.id].hat.equipment.base_constitution_override).toBeNull();
});
