import type { RealtimeConfig } from '../types';
import { cleanCharacterWeatherCities } from './characterWeather';
import type { UserLocationConfig } from './userLocationPrivacy';
import { normalizeFreeWeatherSource } from './weatherSources';
import { resolveXhsDeploymentMode } from './xhsMcpConfig';

export const defaultNewsPlatforms = ['weibo', 'zhihu', 'baidu', 'bilibili', 'douyin'];

// 只比较表单能写入的值。首次保存补写的标记、连接测试和代理地址不属于用户编辑。
function editableValues(config: RealtimeConfig, liteUrl: string) {
    const xhs = config.xhsMcpConfig;
    const mode = resolveXhsDeploymentMode(xhs, liteUrl);
    const holidays = config.userHolidays;
    return {
        ...config,
        userHolidays: [holidays?.enabled ?? false, holidays?.countryCode ?? '', holidays?.subdivisionCode],
        weatherCity: config.weatherCity.trim(),
        weatherCities: Object.entries(cleanCharacterWeatherCities(config.weatherCities)).sort(([a], [b]) => a.localeCompare(b)),
        weatherFreeSource: normalizeFreeWeatherSource(config.weatherFreeSource),
        newsApiKey: config.newsApiKey || '',
        newsPlatforms: config.newsPlatforms ?? defaultNewsPlatforms,
        rssUrls: config.rssUrls ?? [],
        rssCustom: config.rssCustom?.map(item => [item.url, item.name, item.enabled !== false]) ?? [],
        notionNotesDatabaseId: config.notionNotesDatabaseId || '',
        xhsMcpConfig: [
            xhs?.enabled ?? false, mode,
            mode === 'local' ? xhs?.serverUrl.trim() : xhs?.cookie?.trim() || '',
            xhs?.loggedInNickname || '', xhs?.loggedInUserId || '',
        ],
    };
}

type RssSources = NonNullable<RealtimeConfig['rssCustom']>;

export function prepareRssEdit(
    sources: RssSources, builtIn: readonly { url: string }[], index: number | null,
    draftName: string, draftUrl: string,
): { error: string } | { sources: RssSources } {
    const name = draftName.trim(), url = draftUrl.trim();
    if (!name || !url) return { error: !name ? '请填写订阅源名称' : '请填写订阅地址' };
    if (!/^\/rss\/[^\s/]\S*$/i.test(url)) {
        try {
            if (!/^https?:\/\//i.test(url) || !new URL(url).hostname) return { error: '请填写有效的网址或 /rss/ 路径' };
        } catch { return { error: '订阅地址格式不正确' }; }
    }
    if (sources.some((item, i) => i !== index && item.url === url) || builtIn.some(item => item.url === url)) {
        return { error: '这个地址已在订阅源中' };
    }
    return { sources: index === null
        ? [...sources, { name, url }]
        : sources.map((item, i) => i === index ? { ...item, name, url } : item) };
}

export function realtimeSettingsChanged(saved: RealtimeConfig, updates: Partial<RealtimeConfig>, liteUrl: string) {
    const before = editableValues(saved, liteUrl);
    const after = editableValues({ ...saved, ...updates }, liteUrl);
    return (Object.keys(updates) as (keyof RealtimeConfig)[]).some(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

export function locationSettingsChanged(saved: UserLocationConfig, draft: UserLocationConfig) {
    const fields = (value: UserLocationConfig) => [
        value.enabled, value.provider ?? 'basic', value.cacheMinutes ?? 10, value.characterIds?.slice().sort(),
        value.amapKey?.trim() || '', value.geoapifyKey?.trim() || '',
        value.regions.map(r => [r.id, r.name.trim(), r.latitude, r.longitude, r.radiusKm]),
    ];
    return JSON.stringify(fields(saved)) !== JSON.stringify(fields(draft));
}
