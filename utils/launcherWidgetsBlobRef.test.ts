import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { OSTheme } from '../types';
import { DB } from './db';
import { saveThemeChange } from './themeStorage';

// 桌面小组件图（OSTheme.launcherWidgets，槽位 tl / tr / wide；dsq 是方图的旧槽位，迁移成照片组件后清空）存的是 `blobref:` 令牌
// （见 utils/blobRef.ts），二进制在 IndexedDB 里。令牌塞进裸 <img src> 就是一张裂图，所以：
//   · 桌面（Launcher）和外观设置页（Appearance）的每一处缩略图都走 TokenImg；
//   · 上传时用 processImageToBlob + putImageBlob 产出令牌，且必须原样带上各槽位的
//     maxWidth（wide 800 / 其余 500）与 quality 0.9——换成 skipCompression
//     等于把用户的图从压缩过的变成原图直存，体积翻几倍；
//   · OSContext 往 assets 表写 widget_<slot> 时不能按 `data:` 前缀挑着存：令牌不带这个
//     前缀，挑的结果是图只剩 localStorage 一份，下次启动小组件直接没了。
const launcherSource = readFileSync(path.resolve(__dirname, '../apps/Launcher.tsx'), 'utf8');
// 桌面组件各自的源码在 components/launcher/ 下（注册表、内置组件、以后加的组件），和 Launcher.tsx 一起算「桌面」
const launcherWidgetDir = path.resolve(__dirname, '../components/launcher');
const launcherWidgetSources = readdirSync(launcherWidgetDir, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.tsx'))
  .map(file => readFileSync(path.join(launcherWidgetDir, file), 'utf8'));
const imageWidgetsSource = readFileSync(path.join(launcherWidgetDir, 'builtin/ImageWidgets.tsx'), 'utf8');
const photoWidgetSource = readFileSync(path.join(launcherWidgetDir, 'widgets/PhotoWidget.tsx'), 'utf8');
const widgetRegistrySource = readFileSync(path.join(launcherWidgetDir, 'widgetRegistry.tsx'), 'utf8');
const appearanceSource = readFileSync(path.resolve(__dirname, '../apps/Appearance.tsx'), 'utf8');
const base: OSTheme = {wallpaper:'old', hue:10, saturation:40, lightness:55, contentColor:'#fff', darkMode:false};

describe('桌面小组件图的 blobref 读写路径', () => {
  it('上传后存的是令牌，不是 base64', () => {
    expect(appearanceSource).toContain('const blob = await processImageToBlob(file, { maxWidth: maxW, quality: 0.9 });');
    expect(appearanceSource).toContain('const ref = await putImageBlob(blob);');
    expect(appearanceSource).toContain('await commitTheme({ launcherWidgets: { ...current, [activeWidgetSlot]: ref } });');
    expect(appearanceSource).not.toContain('const dataUrl = await processImage(file, { maxWidth: maxW, quality: 0.9 });');
  });

  it('选完图清空输入框，同一张图可以再选', () => {
    for (const handler of ['handleWallpaperUpload', 'handleLockWallpaperUpload', 'handleWidgetUpload', 'handleDecoUpload']) {
      expect(appearanceSource).toMatch(new RegExp(`${handler}\\(e\\.target\\.files\\[0\\]\\);\\s*(\\}\\s*)?e\\.target\\.value = ''`));
    }
  });

  it('压缩口径没变：各槽位的 maxWidth 原样保留，也没顺手加 skipCompression', () => {
    expect(appearanceSource).toContain(
      "const maxW = activeWidgetSlot === 'wide' ? 800 : 500;",
    );
    const upload = appearanceSource.slice(
      appearanceSource.indexOf('const handleWidgetUpload'),
      appearanceSource.indexOf('const removeWidget'),
    );
    expect(upload).not.toContain('skipCompression');
  });

  it('桌面（Launcher）的三个槽位都走 TokenImg，不是裸 <img>', () => {
    // 方图（dsq 槽位）已并入照片组件，桌面上不再读 dsq
    expect(imageWidgetsSource).not.toContain("'dsq'");
    // 左上 / 右上 / 宽图三个装饰图组件共用 decorImageWidget，各自读自己的槽位
    expect(imageWidgetsSource).toContain('const image = theme.launcherWidgets?.[slot];');
    expect(imageWidgetsSource).toContain('<TokenImg value={image} className="w-full h-full object-cover" alt="" loading="lazy" />');
    expect(widgetRegistrySource).toContain("imageTL: decorImageWidget('tl', true),");
    expect(widgetRegistrySource).toContain("imageTR: decorImageWidget('tr', true),");
    expect(widgetRegistrySource).toContain("imageWide: decorImageWidget('wide', false),");
    expect(widgetRegistrySource).not.toContain('SquareImageWidget');
    // 照片组件（每个实例一张图，config.image）也在下面的 <img> 计数范围里
    expect(widgetRegistrySource).toContain('photo: PhotoWidget,');
    // Launcher.tsx 和 components/launcher/ 下所有组件合起来只有两处 <img>：
    // 自由贴纸（内容是 data: / http，不是令牌）、照片组件（令牌先经 useLauncherImage 换成地址）
    expect(launcherWidgetSources.length).toBeGreaterThan(0);
    const bareImgCount = [launcherSource, ...launcherWidgetSources].reduce((count, source) => count + (source.match(/<img\b/g) || []).length, 0);
    expect(bareImgCount).toBe(2);
    expect(launcherSource).toContain('src={deco.content}');
    expect(photoWidgetSource).toContain('const { src, pending } = useLauncherImage(image);');
    expect(photoWidgetSource).toContain('<img src={src} ');
  });

  it('外观设置页的槽位缩略图与 DIY 预览都走 TokenImg', () => {
    // tl / tr / wide 三个槽位共用同一段缩略图 JSX
    expect(appearanceSource).toContain('<TokenImg value={img} className="w-full h-full object-cover" />');
    expect(appearanceSource).not.toContain('<img src={img} className="w-full h-full object-cover" />');
    // 桌面装饰 DIY 的实时预览
    expect(appearanceSource).toContain('<TokenImg value={w[k]} className="w-full h-full object-cover" />');
    expect(appearanceSource).toContain('<TokenImg value={w[\'wide\']} className="w-full h-full object-cover" />');
    expect(appearanceSource).not.toContain('<img src={w[k]}');
  });

  it('槽位令牌原样写入素材表和主题，移除最后一张图片不会在重启后复活', async () => {
    const widgets = { tl:'blobref:b_left', tr:'blobref:b_right', wide:'blobref:b_wide' };
    const {next} = await saveThemeChange(base,{launcherWidgets:{...widgets,bl:'old',br:'old'}});
    expect(next.launcherWidgets).toEqual(widgets);
    for (const [slot,value] of Object.entries(widgets)) expect(await DB.getAsset('widget_'+slot)).toBe(value);
    expect(JSON.parse(localStorage.getItem('os_theme')!).launcherWidgets).toEqual(widgets);
    await saveThemeChange(next,{launcherWidgets:undefined});
    for (const slot of ['tl','tr','wide','bl','br']) expect(await DB.getAsset('widget_'+slot)).toBeNull();
    expect(JSON.parse(localStorage.getItem('os_theme')!).launcherWidgets).toBeUndefined();
  });

  it('应用外观预设替换图片，旧的锁屏指针、旧贴纸和未选中的槽位不再盖回去', async () => {
    await DB.saveAsset('widget_tr','blobref:b_previous');
    await DB.saveAsset('lock_wallpaper','https://example.test/old');
    await DB.saveAsset('deco_old','data:image/png;base64,AA');
    await saveThemeChange(base,{...base,launcherWidgets:{tl:'blobref:b_new'}},{name:'星空'});
    expect(await DB.getAsset('widget_tl')).toBe('blobref:b_new');
    for (const key of ['widget_tr','lock_wallpaper','deco_old']) expect(await DB.getAsset(key)).toBeNull();
  });

  it('主题空间不足时保留旧锁屏、图标与小组件，不动其它素材', async () => {
    const keys = ['widget_tl','lock_wallpaper','icon_music','deco_a','chat_sound'];
    for (const key of keys) await DB.saveAsset(key,'prior');
    const prior = localStorage.getItem('os_theme');
    const setItem = vi.spyOn(localStorage,'setItem').mockImplementationOnce(()=>{throw new Error('quota');});
    try {
      await expect(saveThemeChange(base, {...base, launcherWidgets:{tl:'blobref:b_changed'}}, {
        name:'替换测试', icons:{music:'blobref:b_icon'}, clearIcons:true,
      })).rejects.toThrow('主题保存失败');
    } finally {
      setItem.mockRestore();
    }
    for (const key of keys) expect(await DB.getAsset(key)).toBe('prior');
    expect(localStorage.getItem('os_theme')).toBe(prior);
  });

  it('写入过程中素材事务中止，撤回本次设置，旧数据可继续使用', async () => {
    await DB.saveAsset('widget_tl','before');
    const prior = localStorage.getItem('os_theme');
    const put = IDBObjectStore.prototype.put;
    const abort = vi.spyOn(IDBObjectStore.prototype,'put').mockImplementationOnce(function(this:IDBObjectStore,value) {
      const request = put.call(this,value);
      request.addEventListener('success',()=>this.transaction.abort());
      return request;
    });
    try {
      await expect(saveThemeChange(base,{hue:37,launcherWidgets:{tl:'blobref:b_new'}})).rejects.toThrow();
    } finally {
      abort.mockRestore();
    }
    expect(localStorage.getItem('os_theme')).toBe(prior);
    expect(await DB.getAsset('widget_tl')).toBe('before');
  });
});
