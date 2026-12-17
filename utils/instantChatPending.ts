export const AMSG_INSTANT_CHAT_PENDING_LS_KEY = 'amsg2_instant_chat_pending';

/** 待收记录变动时广播；Chat 界面据此点亮/熄灭「正在输入…」。detail 只带 charId。 */
export const AMSG_INSTANT_CHAT_PENDING_EVENT = 'amsg-instant-chat-pending';

export interface AmsgInstantChatPending {
  charId: string;
  /** 这一轮在云端那条任务的 uuid；连发下一条时用它顶掉未认领的这条。 */
  uuid: string;
  /** 受理时刻（epoch ms），排查时看「这一轮等了多久」用。 */
  acceptedAt: number;
  /** 角色名快照（全局横幅显示用）。必填：唯一写入方恒定带上（角色名为空就是空串）。 */
  charName: string;
  jobTask?: import('./jobInbox').JobChatTask;
}

type PendingMap = Record<string, AmsgInstantChatPending>;

const readPendingMap = (): PendingMap => {
  try {
    const parsed = JSON.parse(localStorage.getItem(AMSG_INSTANT_CHAT_PENDING_LS_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: PendingMap = {};
    for (const [charId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const record = value as Partial<AmsgInstantChatPending> | null;
      if (record && typeof record.uuid === 'string' && typeof record.acceptedAt === 'number') {
        // charName 的形状防御是「防 localStorage 损坏/手改」，不是兼容什么旧记录——
        // 这个 key 与写入方同一次发布上线，缺名就按空串补齐。
        result[charId] = {
          charId,
          uuid: record.uuid,
          acceptedAt: record.acceptedAt,
          charName: typeof record.charName === 'string' ? record.charName : '',
          ...(record.jobTask && {jobTask:record.jobTask}),
        };
      }
    }
    return result;
  } catch {
    return {};
  }
};

const writePendingMap = (map: PendingMap) => {
  // 存储满 / 隐私模式写不进去就算了：指示灯没了比整轮聊天挂掉好。
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(AMSG_INSTANT_CHAT_PENDING_LS_KEY);
    else localStorage.setItem(AMSG_INSTANT_CHAT_PENDING_LS_KEY, JSON.stringify(map));
  } catch { /* 见上 */ }
};

const announcePendingChanged = (charId: string) => {
  try {
    window.dispatchEvent(new CustomEvent(AMSG_INSTANT_CHAT_PENDING_EVENT, { detail: { charId } }));
  } catch { /* SSR / 单测环境没有 window */ }
};

/** 这个角色此刻还欠着一条云端回复吗（没有 = null）。 */
export const getInstantChatPending = (charId: string): AmsgInstantChatPending | null =>
  readPendingMap()[charId] ?? null;

export const listInstantChatPendings = (): AmsgInstantChatPending[] => Object.values(readPendingMap());

/** 受理成功后记一笔。同角色只留最新一条——顶替之后旧 uuid 已经没人认领了。 */
export const setInstantChatPending = (
  charId: string,
  uuid: string,
  acceptedAt = Date.now(),
  charName = '',
  jobTask?: AmsgInstantChatPending['jobTask'],
): void => {
  const map = readPendingMap();
  map[charId] = { charId, uuid, acceptedAt, charName, ...(jobTask && { jobTask }) };
  writePendingMap(map);
  announcePendingChanged(charId);
};

/** 回复到了（或这一轮判定失败）→ 销账。没有记录时是幂等 no-op。 */
export const clearInstantChatPending = (charId: string): boolean => {
  const map = readPendingMap();
  if (!map[charId]) return false;
  delete map[charId];
  writePendingMap(map);
  announcePendingChanged(charId);
  return true;
};

// POST /instant-chat 在飞（发出到 202 之间）的角色。待收记录要等 202 才写，而挂起
// fire_pack 常规上传的那道挡板（amsgStateSync）原本只认待收记录——慢网上传几 MB 的
// 那几秒里，别处打脏触发的常规包（没有 chat 段）可能晚于 POST 内部那次 client-state
// 写入落地，把带 chat 段的包盖掉，worker 到点只会硬失败。所以从按下发送那一刻起就
// 占位，挡板认「占位或待收」，202 后由待收记录接棒，失败则释放。
export const inFlightSends = new Map<string, symbol>();

/** POST /instant-chat 正在飞（还没等到 202/失败）吗。amsgStateSync 的挂起挡板用。 */
export const isInstantChatSendInFlight = (charId: string): boolean => inFlightSends.has(charId);
