import { describe, expect, it } from 'vitest';
import { prepareRssEdit } from './realtimeSettingsDraft';

const original = [{ name: '停用的来源', url: '/rss/a', enabled: false }, { name: '另一个', url: '/rss/b' }];
const builtIn = [{ url: '/rss/c' }];
describe('自定义订阅源', () => {
    it('改名、换址都保留停用状态和未修改行', () => {
        const updated = prepareRssEdit(original, builtIn, 0, '  新名称 ', ' https://test.invalid/rss ');
        expect(updated).toEqual({ sources: [{ name: '新名称', url: 'https://test.invalid/rss', enabled: false }, original[1]] });
        expect(original[0].name).toBe('停用的来源');
        expect(prepareRssEdit(original, builtIn, 0, '改名', '/rss/a')).toEqual({ sources: [{ ...original[0], name: '改名' }, original[1]] });
    });
    it.each(['/rss/b', '/rss/c', '/rss/', 'https://', '//test.invalid', 'data:text/plain,1', ''])('拦下重复或无效的地址 %s', url => {
        expect(prepareRssEdit(original, builtIn, 0, '来源', url)).toHaveProperty('error');
        expect(prepareRssEdit(original, builtIn, null, '来源', url)).toHaveProperty('error');
    });
    it('允许应用内置路径和完整网址', () => {
        for (const url of ['/rss/other', 'https://test.invalid/feed?q=2']) {
            expect(prepareRssEdit(original, builtIn, null, '新源', url)).toEqual({ sources: [...original, { name: '新源', url }] });
        }
    });
});
