import type { ChatTheme, OSTheme } from '../types';
import { DB, openDB } from './db';
import {
    deleteBlobRefIfUnreferenced, getBlobForRef, isBlobRef, migrateChatThemeBlobRefs,
    migrateDataUrlToRef, migrateThemeWidgetImages, stripInlineThemeWidgetImages,
} from './blobRef';
import { toSavedFontRef } from './fontLibrary';

const wallpapers = { wallpaper: 'wallpaper', lockWallpaper: 'lock_wallpaper' } as const;
type Wallpaper = keyof typeof wallpapers;
type Assets = Map<string, string | null>;
type Replacement = {
    name: string;
    icons?: Record<string, string>;
    bubbles?: ChatTheme[];
    clearIcons?: boolean;
    reset?: boolean;
};

async function wallpaperImage(value: string) {
    const stored = isBlobRef(value) ? value : await migrateDataUrlToRef(value);
    if (!isBlobRef(stored)) return { stored, display: value };
    const blob = await getBlobForRef(stored);
    return blob ? { stored, display: URL.createObjectURL(blob) } : null;
}

export async function loadWallpaper(key: Wallpaper, value: string) {
    if (!isBlobRef(value) && !value.startsWith('data:')) return value;
    const image = await wallpaperImage(value);
    if (!image) return undefined;
    if (image.stored !== value) await DB.saveAsset(wallpapers[key], image.stored);
    return image.display;
}

function serializeTheme(theme: OSTheme) {
    const stored = { ...theme };
    if (/^(data|blob):/.test(stored.wallpaper)) stored.wallpaper = '';
    if (stored.lockWallpaper && /^(data|blob):/.test(stored.lockWallpaper)) stored.lockWallpaper = undefined;
    stored.launcherWidgetImage = undefined;
    if (stored.launcherWidgets) {
        stored.launcherWidgets = Object.fromEntries(Object.entries(stored.launcherWidgets)
            .filter(([slot]) => slot !== 'bl' && slot !== 'br')
            .map(([slot, value]) => [slot, value.startsWith('data:') ? '' : value]));
    }
    if (stored.desktopDecorations) {
        stored.desktopDecorations = stored.desktopDecorations.map(d => d.type === 'image' && d.content?.startsWith('data:')
            ? { ...d, content: '' } : d);
    }
    if (stored.customFont?.startsWith('data:')) stored.customFont = '';
    return JSON.stringify(stripInlineThemeWidgetImages(stored));
}

function saveLocal(json: string) {
    try {
        localStorage.setItem('os_theme', json);
    } catch {
        throw new Error('主题保存失败，请检查本机存储空间');
    }
}

// 所有图片转换都在开事务前完成。同步写设置失败时中止素材事务，事务未提交时撤回本次写入的设置。
async function writeTheme(json: string, assets: Assets, prefixes: string[], bubbles: ChatTheme[], decorationKeys?: Set<IDBValidKey>) {
    if (!assets.size && !prefixes.length && !bubbles.length && !decorationKeys) return saveLocal(json);
    const db = await openDB();
    const prior = localStorage.getItem('os_theme');
    const replaced = new Set<string>();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(bubbles.length ? ['assets', 'themes'] : 'assets', 'readwrite');
        const store = tx.objectStore('assets');
        let error: unknown;
        let saved = false;
        tx.oncomplete = () => resolve();
        tx.onabort = () => {
            try {
                if (saved && localStorage.getItem('os_theme') === json) {
                    if (prior === null) localStorage.removeItem('os_theme');
                    else localStorage.setItem('os_theme', prior);
                }
            } catch {
                reject(new Error('素材写入失败，原外观设置未能恢复，请检查本机存储空间'));
                return;
            }
            reject(error ?? tx.error ?? new Error('外观素材未保存'));
        };
        try {
            for (const prefix of prefixes) store.delete(IDBKeyRange.bound(prefix, prefix + '\uffff'));
            if (decorationKeys) {
                const keys = store.getAllKeys(IDBKeyRange.bound('deco_', 'deco_\uffff'));
                keys.onsuccess = () => {
                    for (const key of keys.result) if (!decorationKeys.has(key)) store.delete(key);
                };
            }
            for (const [id, data] of assets) {
                if (id === 'wallpaper' || id === 'lock_wallpaper') {
                    const request = store.get(id);
                    request.onsuccess = () => {
                        const old = request.result?.data;
                        if (old && old !== data && isBlobRef(old)) replaced.add(old);
                    };
                }
                if (data === null) store.delete(id);
                else store.put({id, data});
            }
            for (const bubble of bubbles) tx.objectStore('themes').put(bubble);
            saveLocal(json);
            saved = true;
        } catch (cause) {
            error = cause;
            tx.abort();
        }
    });
    for (const old of replaced) void deleteBlobRefIfUnreferenced(old);
}

/** 普通设置按字段合并，外观预设和还原则替换主题。临时图片地址在提交之后才交接。 */
export async function saveThemeChange(previous: OSTheme, patch: Partial<OSTheme>, replace?: Replacement) {
    let next = { ...(replace ? {} : previous), ...patch, launcherWidgetImage: undefined } as OSTheme;
    const assets: Assets = new Map();
    const prefixes: string[] = [];
    const bubbles: ChatTheme[] = [];
    const icons: Record<string, string> = {};
    if (replace?.clearIcons) prefixes.push('icon_');
    if (replace?.reset) assets.set('launcherWidgetImage', null);
    if (replace?.icons) {
        for (const [id, url] of Object.entries(replace.icons)) {
            const stored = url.startsWith('data:') ? await migrateDataUrlToRef(url) : url;
            icons[id] = stored;
            assets.set('icon_' + id, stored);
        }
    }
    for (const theme of replace?.bubbles ?? []) bubbles.push(await migrateChatThemeBlobRefs(theme));
    if (stripInlineThemeWidgetImages(patch) !== patch) next = await migrateThemeWidgetImages(next);
    if (replace || 'launcherWidgets' in patch) {
        const widgets: Record<string, string> = {};
        if (replace?.reset) prefixes.push('widget_');
        else {
            assets.set('widget_bl', null);
            assets.set('widget_br', null);
        }
        // dsq 是尚未迁入照片组件的方图。旧 bl、br 不再写回。
        for (const slot of ['tl', 'tr', 'wide', 'dsq']) {
            const value = patch.launcherWidgets?.[slot];
            if (!value) {
                assets.set('widget_' + slot, null);
                continue;
            }
            const stored = value.startsWith('data:') ? await migrateDataUrlToRef(value) : value;
            widgets[slot] = stored;
            assets.set('widget_' + slot, stored);
        }
        next.launcherWidgets = Object.keys(widgets).length ? widgets : undefined;
    }
    let decorationKeys: Set<IDBValidKey> | undefined;
    if (replace || 'desktopDecorations' in patch) {
        const old = new Map((previous.desktopDecorations || []).map(d => [d.id, d.content]));
        decorationKeys = new Set();
        for (const item of next.desktopDecorations || []) {
            if (item.type !== 'image' || !item.content?.startsWith('data:')) continue;
            if (replace || old.get(item.id) !== item.content) assets.set('deco_' + item.id, item.content);
            decorationKeys.add('deco_' + item.id);
        }
    }
    if (replace || 'customFont' in patch) {
        if (next.customFont?.startsWith('data:')) {
            const raw = next.customFont;
            try {
                next.customFont = await toSavedFontRef(raw, replace?.name || '外观字体', replace ? '应用预设' : '主题');
            } catch {
                // 旧预设中无法纳入字体库的文件继续走独立素材槽。
                assets.set('custom_font_data', raw);
            }
        }
        if (!assets.has('custom_font_data')) assets.set('custom_font_data', null);
    }

    const created: string[] = [];
    try {
        for (const key of Object.keys(wallpapers) as Wallpaper[]) {
            if (!replace && !(key in patch)) continue;
            const value = next[key];
            if (value?.startsWith('blob:')) {
                if (value === previous[key]) continue;
                throw new Error('临时壁纸地址已失效，请重新选择图片');
            }
            if (value && (isBlobRef(value) || value.startsWith('data:'))) {
                const image = await wallpaperImage(value);
                if (!image) throw new Error('壁纸文件不存在，请重新选择图片');
                if (image.display.startsWith('blob:')) created.push(image.display);
                next[key] = image.display;
                assets.set(wallpapers[key], image.stored);
            } else {
                assets.set(wallpapers[key], null);
            }
        }
        await writeTheme(serializeTheme(next), assets, prefixes, bubbles, decorationKeys);
    } catch (error) {
        for (const url of created) URL.revokeObjectURL(url);
        throw error;
    }
    for (const key of Object.keys(wallpapers) as Wallpaper[]) {
        const old = previous[key];
        if (old?.startsWith('blob:') && next[key] !== old) URL.revokeObjectURL(old);
    }
    return { next, icons, bubbles };
}
