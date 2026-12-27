import {confirmRisk} from './Modal'
import { createContext, useContext, useSyncExternalStore } from 'react';
import { mutationSnapshot, recoverOperation, retryOperation, subscribeMutations, uncertainOperations } from './api';
import type { Run } from './types';

export const RunContext = createContext<Run | null>(null);

function operationName(path: string, method: string) {
  if (path.endsWith('/outfit/undo')) return '撤销角色整套导入及后续补值';
  if (path.endsWith('/undo')) return '撤销库存或掉落操作';
  if (path.endsWith('/outfit/apply')) return '整套导入或资料保存'
  if (path.endsWith('/apply')) return '确认替换'
  if (path.endsWith('/drops/clear')) return '清空掉落';
  if (method === 'DELETE') return '删除记录';
  if (method === 'PATCH') return '管理信息修改';
  if (path.includes('equipment-batch')) return '角色批量保存';
  if (path.includes('warehouse-batch')) return '仓库批量保存';
  if (path.endsWith('/warehouse/clear')) return '清空共享仓库';
  if (path.includes('/quantity')) return '数量修改';
  if (path.includes('/transfer') || path.includes('batch-transfer')) return '掉落入库';
  if (path.endsWith('/characters')) return '角色创建';
  if (path.endsWith('/accounts')) return '账号创建';
  if (path.endsWith('/cycles')) return '周期创建';
  if(path.includes('/warehouse'))return '库存操作';
  if(path.includes('/drops'))return '掉落操作';
  return '装备或设置操作';
}

export function RecoveryNotice() {
  useSyncExternalStore(subscribeMutations, mutationSnapshot);
  const run = useContext(RunContext);
  const operations = uncertainOperations();
  if (!operations.length || !run) return null;
  return <aside className="replacement-note recovery-notice" aria-label="待核对操作">
    <span>上一笔响应未确认。可离开表单，但请先核对再做同类操作。</span>
    {operations.map(([key, value]) => {
      const title = [operationName(value.path, value.method), value.detail].filter(Boolean).join(' · ');
      return <span key={key}>
        <button type="button" onClick={() => void run(() => recoverOperation(key), '上一笔结果已核对，请查看最新记录')}>核对上一笔操作 · {title}</button>
        <button type="button" className="danger" onClick={async() => {
          if (await confirmRisk(`重试原操作「${title}」？若上次未送达，将按原内容实际执行，清空或删除不会自动撤销。`,'重试原操作'))
            void run(() => retryOperation(key), '原操作已重试，请核对最新记录');
        }}>重试原操作</button>
      </span>;
    })}
  </aside>;
}
