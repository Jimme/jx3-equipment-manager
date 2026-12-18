import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, optionalInteger, recoverOperation, retryOperation, uncertainOperations } from './api';

afterEach(() => vi.unstubAllGlobals());

describe('丢失响应后的操作核对', () => {
  it('表单关闭后仍可只读核对，未核对前换标识也不能重做同一操作', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(new Response('{"status":"saved"}'));
    vi.stubGlobal('fetch', fetch);
    const body = { request_id: 'independent-recovery', quantity: 3 };
    await expect(api('/independent', 'POST', body)).rejects.toThrow('原样重试');
    expect(uncertainOperations().some(([key]) => key === body.request_id)).toBe(true);
    await expect(api('/independent', 'POST', { ...body, request_id: 'new-key-cannot-duplicate' })).rejects.toThrow('还有结果待核对');
    await expect(recoverOperation(body.request_id)).resolves.toEqual({ status: 'saved' });
    expect(uncertainOperations().some(([key]) => key === body.request_id)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1].method).toBe('GET');
  });
  it('原样重试复用原标识，修改草稿先核对旧提交且不提交新内容', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce(new Response('{"status":"saved"}'))
      .mockResolvedValueOnce(new Response('{"quantity":2}'));
    vi.stubGlobal('fetch', fetch);
    const original = { request_id: 'lost-response-edit', quantity: 1 };
    await expect(api('/test', 'POST', original)).rejects.toThrow('原样重试');
    await expect(api('/test', 'POST', { ...original, quantity: 2 })).rejects.toMatchObject({ refreshRequired: true });
    expect(fetch.mock.calls[1][1].method).toBe('GET');
    await api('/test', 'POST', { ...original, quantity: 2 });
    const fresh = JSON.parse(fetch.mock.calls[2][1].body);
    expect(fresh.quantity).toBe(2);
    expect(fresh.request_id).not.toBe(original.request_id);
  });
  it('相同输入安全重放，明确拒绝后允许修正，不缓存旧成功掩盖恢复后的状态', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce(new Response('{"quantity":1}'))
      .mockResolvedValueOnce(new Response('{"detail":"恢复后失效"}', { status: 409 }))
      .mockResolvedValueOnce(new Response('{"quantity":2}'));
    vi.stubGlobal('fetch', fetch);
    const input = { request_id: 'replay-original-operation', quantity: 1 };
    await expect(api('/test', 'POST', input)).rejects.toThrow();
    await expect(retryOperation(input.request_id)).resolves.toEqual({ quantity: 1 });
    expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[1][1].body);
    await expect(api('/test', 'POST', input)).rejects.toThrow('恢复后失效');
    await api('/test', 'POST', { ...input, quantity: 2 });
    expect(JSON.parse(fetch.mock.calls[3][1].body).request_id).not.toBe(input.request_id);
  });
});

it('恢复作废的收据禁止重试，未确认期间保存相同输入也只读', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(new Response('{"status":"unknown"}'))
    .mockResolvedValueOnce(new Response('{"status":"invalid"}'));
  vi.stubGlobal('fetch', fetch);
  const input = {request_id:'restore-test'};
  const path = '/accounts/first/warehouse/clear';
  await expect(api(path,'POST',input)).rejects.toThrow();
  await expect(api(path,'POST',input)).rejects.toThrow('尚未查到回执');
  await expect(recoverOperation(input.request_id)).rejects.toThrow('失效');
  await retryOperation(input.request_id);
  expect(fetch.mock.calls.map(c => c[1].method)).toEqual(['POST','GET','GET']);
  expect(fetch.mock.calls[1][0]).toBe('/api/receipts/restore-test?account_id=first');
});

describe('数字录入保留未知与零的区别', () => {
  it('空值不变成零', () => {
    expect(optionalInteger('')).toBeNull();
    expect(optionalInteger('  ')).toBeNull();
    expect(optionalInteger('0')).toBe(0);
    expect(optionalInteger('1110')).toBe(1110);
  });
  it.each(['-1', '1.5', 'abc', 'Infinity', '2147483648'])('拒绝无效数值 %s', value => {
    expect(() => optionalInteger(value)).toThrow();
  });
});
