export const AMSG_INSTANT_CHAT_PENDING_LS_KEY = 'amsg2_instant_chat_pending';

/** 待收记录变动时广播；Chat 界面据此点亮/熄灭「正在输入…」。detail 只带 charId。 */
export const AMSG_INSTANT_CHAT_PENDING_EVENT = 'amsg-instant-chat-pending';

export interface AmsgInstantChatPending {
  charId: string;
  /** 这一轮在云端那条任务的 uuid；连发下一条时用它顶掉未认领的这条。 */
  uuid: string;
  /** 首次提交时刻（epoch ms）。 */
  acceptedAt: number;
  /** 角色名快照（全局横幅显示用）。必填：唯一写入方恒定带上（角色名为空就是空串）。 */
  charName: string;
  replacesMessageIds?: number[];
  replacementVersions?: Record<number, string>;
  jobTask?: import('./jobInbox').JobChatTask;
  anchorId?: number | string;
  clientTaskId?: string;
  unconfirmed?: boolean;
  queryFailed?: boolean;
  superseded?: boolean;
  stopped?: boolean;
  receipts?: {
    expiredNoticeIds?: string[];
    friendFeedTaskId?: string;
    stickerPackIds?: string[];
  };
}

type PendingMap = Record<string, AmsgInstantChatPending>;

const readPendingMap = (strict = false): PendingMap => {
  try {
    const parsed = JSON.parse(localStorage.getItem(AMSG_INSTANT_CHAT_PENDING_LS_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('即时对话待收记录损坏');
    const result: PendingMap = Object.create(null);
    for (const [charId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const record = value as Partial<AmsgInstantChatPending> | null;
      if (record && typeof record.uuid === 'string' && typeof record.acceptedAt === 'number') {
        // 旧表以角色为键，新表以任务为键。
        result[record.uuid] = {
          ...record,
          charId: record.charId ?? charId,
          uuid: record.uuid,
          acceptedAt: record.acceptedAt,
          charName: typeof record.charName === 'string' ? record.charName : '',
        };
      }
    }
    return result;
  } catch (error) {
    if (strict) throw error;
    return {};
  }
};

const writePendingMap = (map: PendingMap, charId: string) => {
  if (Object.keys(map).length === 0) localStorage.removeItem(AMSG_INSTANT_CHAT_PENDING_LS_KEY);
  else localStorage.setItem(AMSG_INSTANT_CHAT_PENDING_LS_KEY, JSON.stringify(map));
  announcePendingChanged(charId);
};

const announcePendingChanged = (charId: string) => {
  try {
    window.dispatchEvent(new CustomEvent(AMSG_INSTANT_CHAT_PENDING_EVENT, { detail: { charId } }));
  } catch { /* SSR / 单测环境没有 window */ }
};

/** 广播和输入灯只展示最新轮。轮询与回执要查全部 UUID。 */
export const listInstantChatReconciliations = (): AmsgInstantChatPending[] => Object.values(readPendingMap());
export const listInstantChatPendings = () => listInstantChatReconciliations().filter(p => !p.superseded && !p.stopped);
export const getInstantChatPending = (charId: string): AmsgInstantChatPending | null =>
  listInstantChatPendings().find(p => p.charId === charId) ?? null;

export const findInstantChatByAnchor = (charId: string, anchorId: number | string) =>
  listInstantChatReconciliations().find(p => p.charId === charId && p.anchorId === anchorId);

export const getInstantChatRound = (charId: string, uuid: string) => {
  const record = readPendingMap()[uuid];
  return record?.charId === charId ? record : undefined;
};

export const updateInstantChatRound = (charId: string, uuid: string,
  patch: Partial<Pick<AmsgInstantChatPending, 'uuid' | 'unconfirmed' | 'queryFailed' | 'stopped'>>) => {
  const map = readPendingMap(true);
  const record = map[uuid];
  if (record?.charId !== charId) return;
  if (patch.uuid && patch.uuid !== uuid && map[patch.uuid]) return;
  const next = { ...record, ...patch };
  delete map[uuid];
  map[next.uuid] = next;
  writePendingMap(map, charId);
  return next;
};

export const setInstantChatPending = (
  charId: string,
  uuid: string,
  acceptedAt = Date.now(),
  charName = '',
  jobTask?: AmsgInstantChatPending['jobTask'],
  submission?: Pick<AmsgInstantChatPending, 'clientTaskId' | 'anchorId' | 'unconfirmed' | 'receipts' | 'replacesMessageIds' | 'replacementVersions'>,
): void => {
  const map = readPendingMap(true);
  for (const round of Object.values(map)) {
    if (round.charId !== charId) continue;
    if (submission?.anchorId !== undefined && round.anchorId === submission.anchorId) {
      throw new Error('这条消息还在等待云端确认');
    }
    round.superseded = true;
  }
  map[uuid] = { charId, uuid, acceptedAt, charName, ...(jobTask && { jobTask }), ...submission };
  writePendingMap(map, charId);
};

/** 只有新请求明确未受理时才恢复上一轮的指示灯。 */
export const clearInstantChatPending = (charId: string, uuid = getInstantChatPending(charId)?.uuid, restoreUuid?: string): boolean => {
  if (!uuid) return false;
  const map = readPendingMap(true);
  if (map[uuid]?.charId !== charId) return false;
  if (!map[uuid].superseded && restoreUuid && map[restoreUuid]?.charId === charId) delete map[restoreUuid].superseded;
  delete map[uuid];
  writePendingMap(map, charId);
  return true;
};

// 打包期间先挂起常规 fire_pack 上传，首次提交前由持久化记录接棒。
export const inFlightSends = new Map<string, symbol>();

/** POST /instant-chat 正在飞（还没等到 202/失败）吗。amsgStateSync 的挂起挡板用。 */
export const isInstantChatSendInFlight = (charId: string): boolean => inFlightSends.has(charId);
