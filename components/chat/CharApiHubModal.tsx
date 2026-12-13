/**
 * CharApiHubModal — 角色级 API 配置聚合面板（聊天加号菜单「API 配置」入口）。
 *
 * 三块内容：
 *  1. 聊天主 API：该角色独立的主模型（dialogueApi，主回复/主动消息凭据走它；同时镜像写
 *     chatApiOverride 供旧主动消息路径）。不同角色适合不同模型，这里选了就覆盖全局默认；
 *     选「跟随全局默认」= 清掉覆盖。
 *  2. 热点阅读：READ_NEWS 全文阅读时是否把网页配图喂给 AI（hotNewsImagesToAI），
 *     模型不识图就关着，防止 image 段直接报错。
 *  3. 主动消息副 API。
 *  4. 上岸计划对话：该角色在上岸计划 App 内对话用的模型（jobHuntApiOverride），
 *     不设 = 跟随聊天主 API（再往上才是全局默认）。
 *
 * 站点/模型的增删改（模板管理）仍只在 系统设置 → API 配置。
 */
import React, { useState, useEffect } from 'react';
import Switch from '../os/Switch';
import Modal from '../os/Modal';
import ApiConnectionPicker, { ApiTriple } from '../os/ApiConnectionPicker';
import { CharacterProfile, APIConfig } from '../../types';

interface CharApiHubModalProps {
    isOpen: boolean;
    onClose: () => void;
    char: CharacterProfile;
    /** 全局主 API（「跟随全局默认」的小字展示用） */
    apiConfig: APIConfig;
    onSave: (patch: Partial<CharacterProfile>) => void;
}

const hostOf = (u?: string): string => {
    try { return u ? new URL(u).hostname : ''; } catch { return u || ''; }
};

const SectionTitle: React.FC<{ label: string; sub?: string }> = ({ label, sub }) => (
    <div className="pt-1">
        <p className="text-xs font-black text-slate-700">{label}</p>
        {sub && <p className="text-[10px] text-slate-400 mt-0.5 leading-relaxed">{sub}</p>}
    </div>
);

const CharApiHubModal: React.FC<CharApiHubModalProps> = ({ isOpen, onClose, char, apiConfig, onSave }) => {
    // 主 API 覆盖（null = 跟随全局）。dialogueApi 是现行字段；老存档可能只有 chatApiOverride，读出来兜底展示，保存时一并迁移。
    const legacyMainApi = char.chatApiOverride?.baseUrl ? char.chatApiOverride : null;
    const [mainApi, setMainApi] = useState<ApiTriple | null>(char.dialogueApi?.baseUrl ? char.dialogueApi : legacyMainApi);
    // 热点图片喂 AI
    const [newsImgToAI, setNewsImgToAI] = useState(!!char.hotNewsImagesToAI);
    // 主动消息副 API
    const [proUseSec, setProUseSec] = useState(!!char.proactiveConfig?.useSecondaryApi);
    const [proSecApi, setProSecApi] = useState<ApiTriple | null>(char.proactiveConfig?.secondaryApi ?? null);
    // 上岸计划对话 API（null = 跟随聊天主 API）
    const [jobApi, setJobApi] = useState<ApiTriple | null>(char.jobHuntApiOverride?.baseUrl ? char.jobHuntApiOverride : null);

    useEffect(() => {
        if (!isOpen) return;
        setMainApi(char.dialogueApi?.baseUrl ? char.dialogueApi : (char.chatApiOverride?.baseUrl ? char.chatApiOverride : null));
        setNewsImgToAI(!!char.hotNewsImagesToAI);
        setProUseSec(!!char.proactiveConfig?.useSecondaryApi);
        setProSecApi(char.proactiveConfig?.secondaryApi ?? null);
        setJobApi(char.jobHuntApiOverride?.baseUrl ? char.jobHuntApiOverride : null);
    }, [isOpen, char.id]);

    const followSub = apiConfig.model ? `${apiConfig.model}　${hostOf(apiConfig.baseUrl)}` : hostOf(apiConfig.baseUrl);
    const mainSub = mainApi?.baseUrl ? `${mainApi.model}　${hostOf(mainApi.baseUrl)}` : followSub;

    const handleSave = () => {
        const mainSnapshot = mainApi?.baseUrl ? { ...mainApi } : undefined;
        const patch: Partial<CharacterProfile> = {
            dialogueApi: mainSnapshot,
            chatApiOverride: mainSnapshot,
            hotNewsImagesToAI: newsImgToAI,
            jobHuntApiOverride: jobApi?.baseUrl ? { ...jobApi } : undefined,
        };
        // 主动消息副 API：不动 proactiveConfig 的其余字段；从未配置过主动消息时给最小骨架
        const pc = char.proactiveConfig;
        patch.proactiveConfig = {
            ...(pc || { enabled: false, intervalMinutes: 60 }),
            useSecondaryApi: proUseSec && !!proSecApi?.baseUrl,
            secondaryApi: proSecApi?.baseUrl ? { ...proSecApi } : undefined,
        };
        onSave(patch);
        onClose();
    };

    return (
        <Modal
            isOpen={isOpen}
            title="API 配置"
            onClose={onClose}
            footer={
                <>
                    <button onClick={onClose} className="flex-1 py-3 bg-slate-100 text-slate-500 font-bold rounded-2xl active:scale-95 transition-transform">取消</button>
                    <button onClick={handleSave} className="flex-1 py-3 bg-blue-500 text-white font-bold rounded-2xl active:scale-95 transition-transform">保存</button>
                </>
            }
        >
            <div className="space-y-4">
                <p className="text-[10px] text-slate-400 leading-relaxed -mt-1">
                    只对「{char.name}」生效。站点/模型的添加与编辑在 系统设置 → API 配置。
                </p>

                {/* 1. 聊天主 API */}
                <div className="space-y-2">
                    <SectionTitle label="聊天主 API" />
                    <ApiConnectionPicker
                        value={mainApi}
                        onChange={setMainApi}
                        followLabel="跟随全局默认"
                        followSub={followSub}
                        compact
                        hint={null}
                    />
                </div>

                {/* 2. 热点阅读 */}
                <div className="space-y-2 pt-1 border-t border-slate-100">
                    <SectionTitle label="热点全文阅读" />
                    <div className="flex items-center justify-between gap-3 bg-slate-50 rounded-2xl px-4 py-3">
                        <span className="text-xs font-bold text-slate-700">同时阅读配图</span>
                        <Switch checked={newsImgToAI} onChange={setNewsImgToAI} aria-label="同时阅读配图"/>
                    </div>
                </div>

                {/* 3. 副 API 聚合（便捷入口） */}
                <div className="space-y-3 pt-1 border-t border-slate-100">
                    <SectionTitle label="主动消息" />

                    <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3 bg-slate-50 rounded-2xl px-4 py-2.5">
                        <span className="text-xs font-bold text-slate-700">使用副 API</span>
                        <Switch checked={proUseSec} onChange={setProUseSec} aria-label="主动消息使用副 API"/>
                    </div>
                        {proUseSec && (
                            <ApiConnectionPicker value={proSecApi} onChange={setProSecApi} compact hint={null} />
                        )}
                    </div>

                </div>

                {/* 4. 上岸计划对话 */}
                <div className="space-y-2 pt-1 border-t border-slate-100">
                    <SectionTitle label="上岸计划对话" />
                    <ApiConnectionPicker
                        value={jobApi}
                        onChange={setJobApi}
                        followLabel="跟随聊天主 API"
                        followSub={mainSub}
                        compact
                        hint={null}
                    />
                </div>
            </div>
        </Modal>
    );
};

export default CharApiHubModal;
