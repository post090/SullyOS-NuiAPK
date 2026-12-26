import type { ActiveMsg2PushStatus, AmsgRemotePushSubscription } from './activeMsgClient';

export const IS_WINDOWS_APP = import.meta.env.VITE_NATIVE_TARGET === 'windows';
const key = 'nui:win:receiver:v1';

function pollEndpoint() {
    let id = localStorage.getItem(key);
    if (!id) {
        id = crypto.randomUUID();
        localStorage.setItem(key, id);
    }
    return 'poll:windows:' + id;
}

export function windowsDelivery(configured: boolean, remote: AmsgRemotePushSubscription | null): ActiveMsg2PushStatus {
    const connected = configured && remote?.exists === true && remote.endpoint === pollEndpoint();
    const detail = !configured ? '请先连接后台' : !remote ? '暂时无法确认接收设备' :
        connected ? '已开启，退出后在下次打开时补收' : remote.exists ? '已有其他接收设备，未切换' : '等待开启';
    return {
        supported: true, permission: 'granted', hasSubscription: connected, localEndpoint: connected ? remote.endpoint : null,
        transport: 'desktop-poll', vapidConfigured: configured, detail, otherDevice: Boolean(configured && remote?.exists && !connected),
    };
}

export function windowsSubscription(remote: AmsgRemotePushSubscription | null, endpoint = pollEndpoint(), mustExist = false) {
    if (!remote) throw new Error('无法核对现有接收设备，暂未变更');
    if (remote.exists && remote.endpoint !== endpoint) throw new Error('已有其他接收设备，请使用独立后台。');
    if (mustExist && !remote.exists) throw new Error('请先在「通知与设备」登记这台电脑。');
    return { endpoint, keys: { p256dh: 'poll', auth: 'poll' } };
}
