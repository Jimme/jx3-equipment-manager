import { requestId } from './requestId';

export class ApiError extends Error {
  constructor(message: string, public status: number, public refreshRequired = false) { super(message); }
}

import type { Data } from './types';

let context: Data | null = null;
export function setOperationContext(data: Data) { context = data; }

function describe(path: string, input: Record<string, unknown>) {
  const [, , accountId, area, id, , slot] = path.split('?')[0].split('/');
  const data = context;
  const account = data?.workspace.accounts.find(a => a.id === accountId)?.name;
  const personId = input.character_id ?? id;
  const person = data?.matrix?.characters.find(c => c.id === personId) ?? data?.characters.find(c => c.id === personId);
  const items = (area === 'warehouse' ? data?.daily?.warehouse : data?.daily?.drops) ?? [];
  const item = id ? items.find(i => i.id === id) : undefined;
  const selected = Array.isArray(input.rows) ? input.rows.map(r => r.id) : [];
  const affected = id === 'clear' ? items : selected.length ? items.filter(i => selected.includes(i.id)) : [];
  const count = affected.reduce((n, i) => n + i.quantity, 0);
  const part = data?.workspace.slots.find(s => s.key === (input.slot ?? slot))?.name;
  return [account, person?.name, part, item && item.label + ' · ' + item.equipment.actual_grade + '品',
    input.name, path.endsWith('/outfit/apply') ? (input.cache_only?'仅补存本地资料，穿戴不变':typeof input.token==='string'? '按角色预览保存，仓库不变':'') :
    path.endsWith('/outfit/undo')?'撤销整套及后续补值':slot && person ? '1 件，原穿戴不回库' : path.includes('/transfer') ? input.quantity + ' 件，扣减掉落并入库'
      : id === 'clear' || selected.length ? count + (selected.length ? ' 件，扣减掉落并入库' : ' 件') : path.endsWith('/equip') ? '1 件，替换原穿戴并扣库存'
      : input.quantity === 0 ? '移除全部 ' + item?.quantity + ' 件' : input.quantity != null ? input.quantity + ' 件' : '']
    .filter(Boolean).join(' · ');
}

type Mutation = { detail: string; path: string; method: string; input: string; sent: Record<string, unknown>; state: 'sending' | 'unknown' | 'saved' };
const mutations = new Map<string, Mutation>();
const listeners = new Set<() => void>();
let mutationRevision = 0;
function changed() { mutationRevision++; for (const listener of listeners) listener(); }
export const mutationSnapshot = () => mutationRevision;
export const subscribeMutations = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const uncertainOperations = () => [...mutations].filter(([, item]) => item.state === 'unknown');
export async function recoverOperation(key: string) {
  const mutation = mutations.get(key);
  if (!mutation || mutation.state !== 'unknown') return;
  const account = mutation.path.match(/^[/]accounts[/]([^/]+)[/](warehouse|drops|history|warehouse-batch|characters[/][^/]+[/]equipment-batch)(?:[/]|$)/)?.[1];
  const query = account ? '?account_id=' + encodeURIComponent(account) : '';
  const result = await request<{status:string}>('/receipts/' + encodeURIComponent(String(mutation.sent.request_id)) + query, 'GET');
  if (result.status !== 'saved' && result.status !== 'invalid')
    throw new ApiError('尚未查到回执，操作仍未确认。可稍后核对，或确认后重试原操作。', 0);
  mutation.state = 'saved';
  changed();
  if (result.status === 'invalid') throw new ApiError('恢复或删除后原回执已失效，请核对最新记录', 409, true);
  return result;
}

export async function retryOperation(key: string) {
  const mutation = mutations.get(key);
  if (!mutation || mutation.state !== 'unknown') return;
  try { return await sendMutation(mutation); }
  catch (error) {
    if ((mutation as Mutation).state === 'saved') throw new ApiError(`${error instanceof Error ? error.message : '请求被拒绝'} 上一笔已明确未再次执行，请核对最新状态。`, 409, true);
    throw error;
  }
}
export function isMutationUncertain(key: string): boolean {
  const state = mutations.get(key)?.state;
  return state === 'unknown' || state === 'sending';
}
if (typeof window !== 'undefined') window.addEventListener('beforeunload', event => {
  if (![...mutations.values()].some(item => item.state === 'unknown' || item.state === 'sending')) return;
  event.preventDefault(); event.returnValue = '';
});

async function request<T>(path: string, method: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      cache: 'no-store',
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new ApiError('无法连接应用，请检查服务是否正在运行。', 0);
  }
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    const detail = result.detail;
    throw new ApiError(typeof detail === 'string' ? detail : Array.isArray(detail)
      ? detail.map((item: { loc?: string[]; msg?: string }) => `${item.loc?.slice(1).join('.') ?? ''}：${item.msg ?? '输入无效'}`).join('；')
      : `请求失败（${response.status}）`, response.status);
  }
  return response.json();
}

async function sendMutation<T>(mutation: Mutation): Promise<T> {
  mutation.state = 'sending';
  changed();
  try {
    const result = await request<T>(mutation.path, mutation.method, mutation.sent);
    mutation.state = 'saved';
    changed();
    return result;
  } catch (error) {
    const uncertain = !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
    mutation.state = uncertain ? 'unknown' : 'saved';
    changed();
    if (uncertain) throw new ApiError(`${error instanceof Error ? error.message : '响应读取失败'} 操作结果待核对，请先核对回执。如需原样重试，请点「重试原操作」。`, 0);
    throw error;
  }
}

export async function api<T>(path: string, method = 'GET', body?: unknown, operation?:string): Promise<T> {
  const object = body && typeof body === 'object' ? body as Record<string, unknown> : null;
  if (!object || typeof object.request_id !== 'string' || method === 'GET') return request<T>(path, method, body);
  const key = object.request_id;
  const input = JSON.stringify([path, method, object]);
  const previous = mutations.get(key);
  const group = (value: string) => value.split('?')[0].replace(/\/warehouse\/[^/]+\/equip$/, '/warehouse/equip').replace(/\/drops\/[^/]+\/transfer$|\/drops\/batch-transfer$/, '/drops/transfer');
  if (!previous && [...mutations.values()].some(item => group(item.path) === group(path) && item.method === method && item.state !== 'saved')) {
    throw new ApiError('此项还有结果待核对的上一笔操作，请先使用「核对上一笔操作」', 409);
  }
  if (previous?.state === 'sending') throw new ApiError('上一笔操作正在提交，请稍候', 409);
  if (previous?.state === 'unknown') {
    await recoverOperation(key);
    throw new ApiError('前一次操作已核对为保存成功。本次新输入尚未提交，请核对最新状态后再保存。', 409, true);
  }
  if (previous?.input === input) return sendMutation<T>(previous);
  const mutation: Mutation = { detail: [describe(path, object),object.cache_only?null:operation].filter(Boolean).join(' · '), path, method, input, sent: JSON.parse(JSON.stringify({ ...object, request_id: previous ? requestId() : key })), state: 'sending' };
  mutations.set(key, mutation);
  changed();
  if (mutations.size > 100) {
    const oldest = [...mutations].find(([id, item]) => id !== key && item.state === 'saved');
    if (oldest) mutations.delete(oldest[0]);
  }
  return sendMutation<T>(mutation);
}

export function optionalInteger(value: string): number | null {
  if (!value.trim()) return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > 2147483647) throw new Error('请输入有效的非负整数');
  return number;
}
