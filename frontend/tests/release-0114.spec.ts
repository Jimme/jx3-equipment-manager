import { expect, test } from '@playwright/test';

test('换周期后可逐行指定原周期和真实品级', async ({ page, request }) => {
  const old = await (await request.post('/api/cycles', { data: { name: '示意旧版' } })).json();
  const reputation = String(1110);
  const next = await (await request.post('/api/cycles', { data: { name: '示意新版' } })).json();
  const raid = String(1200);
  const account = await (await request.post('/api/accounts', { data: { name: '换版验收账号' } })).json();
  const base = `/api/accounts/${account.id}`;
  const character = await (await request.post(base + '/characters', { data: { name: '换版验收角色' } })).json();
  await page.goto('/');
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByLabel('游戏账号', { exact: true }).selectOption(account.id);
  await page.getByRole('button', { name: '换版验收角色 批量录入装备' }).click();
  const form = page.getByRole('dialog');
  await expect(form.getByLabel('批量统一来源')).toHaveCount(0);
  await expect(form.getByText('套用全部 12 个部位')).toBeVisible();
  const rows = form.locator('.batch-table tbody tr');
  await expect(rows).toHaveCount(12);
  const scroll = form.locator('.batch-scroll');
  expect(await scroll.evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBeTruthy();
  await form.getByLabel('批量统一品级').fill(reputation);
  await form.getByLabel('帽子原周期').selectOption(old.id);
  await expect(form.getByLabel('帽子批量品级')).toHaveValue('1110');
  await form.getByLabel('上衣批量品级').fill(raid);
  await expect(form.getByLabel('上衣批量品级')).toHaveValue('1200');
  const last = (await rows.last().boundingBox())!;
  const bounds = (await scroll.boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1);
  expect(await scroll.evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBeTruthy();
  const preview = form.getByRole('button', { name: '预览整批更改' });
  const previewBounds = (await preview.boundingBox())!;
  expect(previewBounds.y + previewBounds.height).toBeLessThan(768);
  const more = form.getByRole('button', { name: '帽子更多属性' });
  await more.click();
  await expect(form.getByLabel('帽子批量装备名称')).toBeVisible();
  await more.click();
  await expect(rows).toHaveCount(12);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await scroll.evaluate(node => node.scrollWidth <= node.clientWidth + 2)).toBe(true);
  await page.setViewportSize({ width: 1366, height: 768 });
  await form.getByRole('button', { name: '预览整批更改' }).click();
  await expect(form.getByLabel('角色批量预览')).toContainText('示意旧版');
  await expect(form.getByLabel('角色批量预览')).toContainText('示意新版');
  await form.getByRole('button', { name: '确认整批保存并备份' }).click();
  await expect(form).not.toBeVisible();
  const worn = (await (await request.get(base + '/matrix')).json()).cells[character.id];
  expect(worn.hat.equipment).toMatchObject({ actual_grade: 1110, cycle_origin_id: old.id });
  expect(worn.chest.equipment).toMatchObject({ actual_grade: 1200, cycle_origin_id: next.id });
  expect((await request.post(base + '/warehouse', { data: {
    request_id: crypto.randomUUID(), quantity: 1,
    equipment: { cycle_origin_id:next.id,actual_grade:Number(raid), equipment_type: 'weapon', has_constitution_socket: false, green_stats_ok: true },
    choices: { enchant: { state: 'configured', name: '示意附魔' } },
  } })).ok()).toBeTruthy();
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  const weapon = page.getByRole('button', { name: '使用武器共享仓库配置1' });
  await expect(weapon).toContainText('×1');
  await expect(weapon).toContainText('1200');
  await expect(weapon).toHaveAccessibleDescription(/1200 品/);
  await expect(weapon).not.toContainText(/附魔|五彩石/);
  await page.getByRole('button', { name: '共享仓库', exact: true }).click();
  const list = page.getByRole('region', { name: '装备明细' });
  await expect(list.getByText('附魔：示意附魔', { exact: false })).toBeHidden();
  await list.getByText('详情', { exact: true }).click();
  await expect(list.getByText('附魔：示意附魔', { exact: false })).toBeVisible();
});
