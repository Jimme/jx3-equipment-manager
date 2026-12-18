import { fixtureSource } from './sourceFixture';
import { expect, test } from '@playwright/test';

test('切换后保留数量草稿，核对清仓不会写入，重试须独立确认', async ({ page, request }) => {
  const cycle = await (await request.post('/api/cycles', { data: { name: '只读核对周期' } })).json();
  const sourceId = await fixtureSource(request, cycle.id, 1110);
  const account = await (await request.post('/api/accounts', { data: { name: '只读核对账号' } })).json();
  const prefix = `/api/accounts/${account.id}`;
  const stock = await (await request.post(prefix + '/warehouse', { data: {
    request_id: crypto.randomUUID(), quantity: 2,
    equipment: { source_id: sourceId, equipment_type: 'hat', has_constitution_socket: true, green_stats_ok: true },
  } })).json();
  await page.goto('/');
  await page.getByLabel('游戏账号', { exact: true }).selectOption(account.id);
  await page.getByRole('button', { name: '共享仓库', exact: true }).click();
  await page.getByRole('button', { name: `修改${stock.label}数量`, exact: true }).click();
  await page.getByLabel('实际数量').fill('3');
  const btn = (name:string) => page.getByRole('button', {name,exact:true});
  await btn('缺口明细').click();
  await btn('共享仓库').click();
  await expect(page.getByLabel('实际数量')).toHaveValue('3');
  await btn('取消修改数量').click();
  let writes = 0;
  page.on('request', req => { if (req.method() !== 'GET') writes++; });
  await page.route('**/warehouse/clear', r => r.abort(), {times:1});
  page.once('dialog', d => d.accept());
  await btn('清空共享仓库').click();
  await page.getByRole('button',{name:/核对上一笔操作.*清空共享仓库.*2 件/}).click();
  await expect(page.getByText(/尚未查到回执/)).toBeVisible();
  expect(writes).toBe(1);
  const daily = async () => (await (await request.get(prefix + '/daily')).json()).warehouse;
  expect(await daily()).toHaveLength(1);
  page.once('dialog', d => d.accept());
  const retry = page.waitForResponse(r => r.url().endsWith('/warehouse/clear'));
  await btn('重试原操作').click();
  expect((await retry).ok()).toBe(true);
  await expect(page.getByLabel('待核对操作')).toHaveCount(0);
  expect(writes).toBe(2);
  expect(await daily()).toHaveLength(0);
});

test('同名角色、清单独立读取、进度失败恢复和失效账号草稿', async ({page,request}) => {
  const write = async (path:string, data:object, method='POST') => {
    const r = await request.fetch('/api/'+path, {method,data});
    expect(r.ok()).toBe(true);
    return r.json();
  };
  const cycle = await write('cycles',{name:'019校验周期'});
  const source = await fixtureSource(request, cycle.id, 1110);
  const account = await write('accounts',{name:'019重复姓名'});
  const base = 'accounts/'+account.id;
  const one = await write(base+'/characters',{name:'明月'});
  await write(base+'/preferences',{target_grade:1110},'PATCH');
  await page.goto('/');
  await page.getByLabel('游戏账号',{exact:true}).selectOption(account.id);
  const btn = (name:string) => page.getByRole('button',{name,exact:true});
  await expect(btn('明月 帽子')).toBeVisible();
  const two = await write(base+'/characters',{name:'明月', sort_order:100});
  await write(base+'/warehouse',{request_id:crypto.randomUUID(),quantity:1,
    equipment:{source_id:source,equipment_type:'hat',green_stats_ok:true,has_constitution_socket:true}});
  await btn('缺口明细').click();
  await page.locator('.candidate-list button').last().click();
  await expect(page.getByRole('dialog')).toContainText('明月（2）');
  await btn('关闭').click();
  await expect(btn('明月（2） 帽子')).toBeVisible();
  await btn('需求清单').click();
  await expect(page.getByText('还缺 23 件')).toBeVisible();
  await btn('仅选此人 明月（2）').click();
  await expect(page.getByText('还缺 11 件')).toBeVisible();
  await page.route('**/raid-progress', r => r.abort(), {times:1});
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText(/副本进度未更新/)).toHaveCount(1);
  await expect(btn('复制清单')).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText(/副本进度未更新/)).toHaveCount(0);
  await page.route('**/snapshot',r => r.abort(),{times:1});
  await btn('刷新装备').click();
  await expect(btn('复制清单')).toHaveCount(0);
  await btn('刷新装备').click();
  await expect(page.getByText('还缺 11 件')).toBeVisible();
  await btn('关闭').click();
  await btn('明月 帽子').click();
  await btn('手动录入').click();
  await page.getByLabel('来源预设').selectOption(source);
  for (const radio of await page.locator('dialog input[type=radio][value=false]').all()) await radio.check();
  await write(base,{archived:true,expected_version:account.version,request_id:crypto.randomUUID()},'PATCH');
  await btn('保存装备').click();
  await expect(page.getByRole('dialog')).toContainText('已停止提交');
  await expect(page.getByLabel('来源预设')).toHaveValue(source);
  await expect(btn('保存装备')).toBeDisabled();
  expect(one.id).not.toBe(two.id);
});

test('五千行数值表分页输入、切表和零值保留', async ({page, request}) => {
  const cycle = await (await request.post('/api/cycles', {data:{name:'019大表'}})).json();
  await page.route('**/cycles/'+cycle.id+'/data', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.tables.rainbow = Array.from({length:5000},(_,i) => ({name:'模拟'+i,constitution:null}));
    await route.fulfill({response,json});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'周期与来源',exact:true}).click();
  await page.getByRole('button',{name:'数值配置',exact:true}).click();
  const kind = page.getByLabel('数值表',{exact:true});
  await kind.selectOption('rainbow');
  const first = page.getByLabel('第1行体质',{exact:true});
  await expect(first).toBeVisible();
  await expect(page.locator('.config-table tbody tr')).toHaveCount(50);
  await first.pressSequentially('12345');
  await first.fill('0');
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await page.getByLabel('第51行体质',{exact:true}).fill('9');
  await kind.selectOption('stone');
  await kind.selectOption('rainbow');
  await expect(page.getByLabel('第51行体质',{exact:true})).toHaveValue('9');
  await page.getByRole('button',{name:'上一页',exact:true}).click();
  await expect(first).toHaveValue('0');
});
