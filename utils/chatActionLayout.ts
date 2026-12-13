export const actions: Record<string, string> = {
    'api-hub': 'API 配置 模型 预设 接口',
    'chat-search': '搜索记录 查找 历史 聊天记录',
    'collaboration': '协同工作 协作 文件',
    'meetup': '见面 约会',
    'transfer': '转账 钱 红包',
    'poke': '戳一戳 拍拍',
    'image': '相册 照片 图片 拍照 相机 截图',
    'audio': '音频 录音 音乐 文件 声音',
    'settings': '设置 聊天设置 偏好',
    'reroll': '重新生成 重答 重抽 重写',
    'schedule': '日程/情绪 日历 日程/情绪 心情 日程与情绪',
    'away-message': '离开后消息 离线 消息 推送 勿扰',
    'active-msg-2': '主动消息 2.0 主动消息 2.0 定时 后台 排期 主动消息',
    'jobhunt-panel': '上岸计划 求职 面试 简历 委托',
    'mcd-not-configured': '麦当劳 结束麦请求 麦麦',
    'luckin-not-configured': '瑞一杯 瑞幸 咖啡 结束瑞一杯',
    'html-mode-toggle': 'HTML模式 HTML已开 卡片 HTML 模式',
    'thinking-settings': '展示思考 展示思考 思考已开 思维链 心象',
    'fine-tune': '聊天装扮 外观 主题 气泡 布局 装修 美化 壁纸',
    'chrome-css': '白框 css 美化 样式',
    'archive': '记忆归档 旧版 总结 归档中',
    'chrome-sound': '提示音 声音 铃声 音效',
    'memory-link': '对话校准 记忆 修补 格式 重答',
    'favorites': '收藏 收藏夹 星标',
    'export-chat': '聊天记录管理 聊天记录管理 备份 导入 导出 记录管理',
    'send-voice': '发语音 语音条 麦克风 录音 说话',
};
export const actionGroups: [string, string[]][] = [
    ['发送与互动', ['image', 'send-voice', 'audio', 'poke', 'meetup', 'transfer', 'mcd-not-configured', 'luckin-not-configured']],
    ['对话与资料', ['chat-search', 'favorites', 'memory-link', 'reroll', 'jobhunt-panel', 'collaboration', 'archive', 'export-chat']],
    ['角色与消息', ['schedule', 'active-msg-2', 'away-message', 'thinking-settings']],
    ['外观与设置', ['fine-tune', 'chrome-css', 'chrome-sound', 'html-mode-toggle', 'api-hub', 'settings']],
];
export const defaultActions = ['image', 'send-voice', 'chat-search', 'favorites', 'meetup', 'poke', 'schedule', 'settings'];

export interface ActionLayout {
    shared: string[];
    personal: Record<string, string[]>;
}

export function normalizeLayout(value: unknown): ActionLayout | undefined {
    if (!value || typeof value !== 'object') return;
    const {shared, personal} = value as ActionLayout;
    const valid = (ids: unknown) => Array.isArray(ids)
        ? [...new Set(ids.filter((id): id is string => typeof id === 'string' && Object.hasOwn(actions, id)))].slice(0, 8)
        : [];
    const common = valid(shared);
    return {
        shared: common.length ? common : defaultActions,
        personal: personal && typeof personal === 'object'
            ? Object.fromEntries(Object.entries(personal).map(([id, ids]) => [id, valid(ids)] as const).filter(([, ids]) => ids.length))
            : {},
    };
}

export function swapActions(list: string[], from: number, to: number): string[] {
    const next = [...list];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
}
