// 消息替换、区间整理和手动校准共用同一角色的写入权。
const active = new Set<string>();

export const isMemoryBusy = (charId: string) => active.has(charId);

export function lockMemoryForTurnRevision(charId: string): (() => void) | null {
    if (active.has(charId)) return null;
    active.add(charId);
    return () => { active.delete(charId); };
}
