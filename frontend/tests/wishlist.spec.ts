import { test, expect } from '@playwright/test';

test('需求清单 · 角色标准、共享库存、临时排除、手动复制和窄屏', async ({page, request}) => {
  async function write(path: string, data: object) {
    const r = await request.post('/api/' + path, { data });
    expect(r.ok(), await r.text()).toBeTruthy();
    return r.json();
  }
  const cycle = await write('cycles', { name:'清单测试周期' });
  const account = await write('accounts', { name:'清单私有账号' });
  const base = 'accounts/' + account.id;
  const source = await write('cycles/' + cycle.id + '/sources', { name:'普通', short_label:'pt', actual_grade:1110, source_type:'测试' });
  for (const name of ['明月','青山','长风']) await write(base + '/characters', { name });
  const equipment = { equipment_type:'hat', source_id:source.id, has_constitution_socket:true, green_stats_ok:true };
  await write(base + '/warehouse', { equipment, quantity:2, request_id:crypto.randomUUID() });
  const drop = await write(base + '/drops', { equipment, quantity:1, request_id:crypto.randomUUID() });
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value:undefined, configurable:true }));
  await page.goto('/');
  await page.getByLabel('游戏账号', {exact:true}).selectOption(account.id);
  const btn = (name:string) => page.getByRole('button', { name, exact:true });
  const check = (name:string) => page.getByRole('checkbox', { name, exact:true });
  const writes: string[] = [];
  page.on('request', req => {
    if (req.url().includes('/api/') && !['GET','HEAD','OPTIONS'].includes(req.method())) writes.push(req.method());
  });
  const snapshot = async () => {
    const matrix = await (await request.get('/api/' + base + '/matrix')).json();
    const daily = await (await request.get('/api/' + base + '/daily?include_gaps=false')).json();
    return { cells:matrix.cells, account:matrix.account, daily };
  };
  const before = await snapshot();
  const open = btn('需求清单');
  const text = page.getByLabel('待复制清单');
  await open.click();
  await expect(btn('复制清单')).toHaveCount(0);
  await page.getByLabel('统一 最低来源').selectOption(source.id);
  await page.getByRole('dialog').getByRole('button',{name:'应用',exact:true}).click();
  await expect(page.getByText('还缺 34 件')).toBeVisible();
  await expect(text).not.toHaveValue(/清单私有账号/);
  await expect(text).toHaveValue(/戒指×2/);
  await check('扣除仓库').uncheck();
  await expect(page.getByText('还缺 36 件')).toBeVisible();
  await check('扣除仓库').check();
  await check('扣除掉落').check();
  await expect(text).not.toHaveValue(/帽子/);
  expect(await snapshot()).toEqual(before);
  // Simulate a separate user's transfer through the test API, never through the wishlist.
  await write(base + '/drops/' + drop.id + '/transfer', { request_id:crypto.randomUUID(), expected_version:drop.version, quantity:1 });
  const transferred = await snapshot();
  await btn('刷新装备').click();
  await expect(page.getByText('还缺 33 件')).toBeVisible();
  await check('长风').uncheck();
  await expect(page.getByText('还缺 22 件')).toBeVisible();
  await check('青山 绿字').uncheck();
  await page.locator('.wish summary').click();
  await check('戒指1').first().uncheck();
  await expect(page.getByText('还缺 21 件')).toBeVisible();
  await check('戒指1').first().check();
  await page.locator('.wish summary').click();
  for (const mode of ['按部位','合并需求','按角色']) {
    await btn(mode).click();
    await expect(page.getByText('还缺 22 件')).toBeVisible();
  }
  await btn('复制清单').click();
  await expect(page.getByText(/无法自动复制/)).toBeVisible();
  expect(await text.evaluate((el: HTMLTextAreaElement) => el.selectionEnd - el.selectionStart)).toBe((await text.inputValue()).length);
  for (const width of [1920,1366,390,320]) {
    await page.setViewportSize({width,height:800});
    const dialog = page.getByRole('dialog');
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.JX3_WISH_SHOTS) await page.screenshot({path:'../.tools/wish-' + width + '.png'});
  }
  await btn('关闭').click();
  await open.click();
  await expect(check('青山 绿字')).not.toBeChecked();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value:{
    writeText: async (value: string) => { document.body.dataset.copy = value; },
  }}));
  await check('精简').check();
  await btn('复制清单').click();
  await expect(page.getByText('已复制', {exact:true})).toBeVisible();
  expect(await page.locator('body').getAttribute('data-copy')).toBe(await text.inputValue());
  await btn('反选').click();
  await expect(page.getByText('请先选择角色')).toBeVisible();
  await btn('全选').click();
  await expect(page.getByText('还缺 33 件')).toBeVisible();
  await btn('关闭').click();
  expect(writes).toEqual([]);
  expect(await snapshot()).toEqual(transferred);
  const other = await write('accounts', { name:'清单另一账号' });
  await write('accounts/' + other.id + '/characters', { name:'青山' });
  await page.reload();
  await page.getByLabel('游戏账号', {exact:true}).selectOption(other.id);
  await open.click();
  await expect(check('青山 绿字')).toBeChecked();
  await expect(btn('复制清单')).toHaveCount(0);
});
