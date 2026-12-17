import React, {useEffect, useRef, useState} from 'react';
import {useOS} from '../../context/OSContext';
import Home3DEntry from './Home3DEntry';
import HomeFigureStudio from '../../components/character/HomeFigureStudio';
import {isHomeDefinition} from './homeDefinition';
import {isScheduleFeatureOn, requestDailySchedule, isScheduleGeneratingFor} from '../../utils/scheduleGenerator';
import {useTodaySchedule} from '../../hooks/useTodaySchedule';
import {useLocalBackHandler} from '../../hooks/useLocalBackHandler';
import {useModalOpenMarker} from '../../utils/modalOpenMarker';
import {resolveGlobalMainApi, isRunnableLlmApi} from '../../utils/apiSlots';
import {trackEvent} from '../../utils/analytics';
import {hasHomeSchedulePositions} from '../../utils/homeSchedule';
import {createStarterHome} from './starterHome.js';
import {HomePalettePicker} from './HomePalettePicker';
import {markAmsgStateDirty} from '../../utils/amsgStateSync';
import TokenImg from '../../components/os/TokenImg';
import BackButton from '../../components/os/BackButton';
import {UserCircle,CheckCircle} from '@phosphor-icons/react';
import {homelyPaletteStyle} from '../../components/os/homelyPalette';

export default function Home3DSetupEntry(props: React.ComponentProps<typeof Home3DEntry>) {
    const {userProfile, apiConfig: configured, apiPresets, groups, realtimeConfig, theme} = useOS();
    const apiConfig = resolveGlobalMainApi(configured, apiPresets);
    // 入住引导、双方手办柜和捏人器共用居家配色，整个流程底色一致
    const homelyStyle = homelyPaletteStyle(theme?.homelyPalette);
    const char = props.character;
    const homely = props.presentation === 'homely';
    const [figureOwner, setFigureOwner] = useState<'user' | 'char' | 'choose' | null>(null);
    const [skipSchedule, setSkipSchedule] = useState(false);
    const [busy, setBusy] = useState(false), [error, setError] = useState('');
    useModalOpenMarker(!props.suspended && figureOwner !== null);
    useLocalBackHandler(() => {setFigureOwner(null); return true;}, 40, !props.suspended && figureOwner === 'choose');
    const alive = useRef(true);
    useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
    const defined = isHomeDefinition(char?.homeDefinition);
    const hasRooms = !!char?.home3D?.rooms.length;
    const onChange = useRef(props.onChange); onChange.current = props.onChange;
    const choosePalette = async (palette:string) => {
        if(busy)return;setBusy(true);setError('');
        try {
            const response=await fetch(`${import.meta.env.BASE_URL}room3d/catalog.json`);
            if(!response.ok)throw Error('房间素材加载失败');
            const catalog=await response.json();
            if(alive.current)onChange.current(createStarterHome(catalog,palette));
        }catch(e){if(alive.current)setError(String(e));}
        finally{if(alive.current)setBusy(false);}
    };
    const check = !!char && defined && hasRooms && isScheduleFeatureOn(char) && !skipSchedule;
    const {current, reload} = useTodaySchedule(char, check && !props.suspended);
    const ready = !!char && !!current && hasHomeSchedulePositions(current.schedule, char);
    const repair = !!current?.schedule?.generatedAt;
    useEffect(() => {
        if (ready) setSkipSchedule(true);
    }, [ready]);
    const regenerate = async () => {
        if (!char || busy) return;
        // 聊天那边（含云端）正在生成这个角色的日程时不另起一份：晚到的那份会把这里刚生成的盖掉。
        if (isScheduleGeneratingFor(char.id)) {setError('这个角色的日程正在生成，稍等片刻再试。'); return;}
        if (!isRunnableLlmApi(apiConfig)) {setError('请先设置主对话接口地址和模型'); return;}
        setBusy(true); setError('');
        try {
            const result = await requestDailySchedule(char, userProfile, apiConfig, true, 'home');
            if (!hasHomeSchedulePositions(result, char)) throw Error(repair ? '位置不完整，原日程已保留' : '日程生成失败，请重试');
            trackEvent(repair ? '家园补全日程位置' : '家园生成日程');
            if (!result?.voyage) markAmsgStateDirty({char, userProfile, groups, realtimeConfig});
            if (alive.current) setSkipSchedule(true);
        } catch (e) {
            trackEvent(repair ? '家园补全日程位置失败' : '家园生成日程失败');
            if (alive.current) setError(e instanceof Error ? e.message : String(e));
        }
        finally {if (alive.current) setBusy(false);}
    };
    if (!char) return <Home3DEntry {...props} />;
    const charReady = !!char.chibiStudio?.home3D?.state, userReady = homely || !!userProfile.chibiStudio?.home3D?.state;
    const residents = homely ? [] : [
        ...(userReady ? [{id: 'user', label: userProfile.name || '你', state: userProfile.chibiStudio!.home3D!.state, hair: userProfile.chibiStudio!.home3D!.hair}] : []),
        ...(props.residents ?? []).filter(resident => resident.id !== 'user'),
    ];
    let gate: React.ReactNode;
    const button = 'transition-colors hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-current min-h-[48px] w-full rounded-xl border border-[#b0b0b0] px-4 py-3 mt-3 disabled:opacity-40';
    if (!charReady || !userReady || !hasRooms || check && !ready) {
        gate = <section className="home-definition" style={homelyStyle}><div className="home-definition-content">
            <BackButton onClick={() => {if (!busy) props.onBack();}} />
            <p className="home-definition-eyebrow">入住　{!charReady || !userReady?'认识住客':'安排日常'}</p>
            <h1>{!charReady || !userReady ? '谁住在这里？' : '让日程找到房间'}</h1>
            {!charReady || !userReady ? <>
                <div className="home-resident-choices">{[{id:'char' as const,name:char.name,ready:charReady,img:char.chibiStudio?.home3D?.img??char.sprites?.chibi},{id:'user' as const,name:userProfile.name||'你',ready:userReady,img:userProfile.chibiStudio?.home3D?.img??userProfile.vrState?.chibi?.img}].filter(owner=>!homely||owner.id==='char').map(owner=><button key={owner.id} onClick={()=>setFigureOwner(owner.id)} aria-label={`${owner.id==='char'?char.name:'你'}的形象，${owner.ready?'已准备好，可修改':'去捏人'}`}><span className="home-resident-preview">{owner.img?<TokenImg value={owner.img}/>:<UserCircle size={76} weight="thin"/>}</span><strong>{owner.name}</strong><span>{owner.ready?<><CheckCircle/>准备好了</>:'选择形象'}</span></button>)}</div></> : !current ? <p role="status">正在读取日程…</p> : <>
                {current.status === 'error' ? <p role="alert">日程读取失败</p> : <>
                    <p className="home-onboarding-footnote">{repair ? '保留今日安排，调用一次模型' : '调用一次模型'}</p>
                    <button className="home-definition-submit" disabled={busy} onClick={() => void regenerate()}>
                        {busy ? '正在安排…' : repair ? '补全房间位置' : '生成今日日程'}
                    </button>
                </>}
                <button className={button} disabled={busy} onClick={() => setSkipSchedule(true)}>稍后再说，先进入家园</button></>}
            {error && <div role="alert" className="mt-4 text-sm text-red-700">{error}</div>}
            {(error || current?.status === 'error') && <button className={button} disabled={busy} onClick={() => {setError(''); reload();}}>重新检查</button>}
        </div></section>;
    }
    if(!hasRooms&&charReady&&userReady)gate=<section className="home-definition" style={homelyStyle}><div className="home-definition-content"><BackButton onClick={props.onBack} /><HomePalettePicker busy={busy} onChoose={id=>void choosePalette(id)}/>{error&&<p role="alert">{error}</p>}</div></section>;
    return <><Home3DEntry {...props} suspended={props.suspended||figureOwner!==null} user={userProfile} api={apiConfig} conversationContext={{groups,realtimeConfig}} residents={residents} formStyle={homelyStyle} beforeEnter={gate} onFigures={() => setFigureOwner(homely?'char':'choose')} />
        {figureOwner==='choose'?<div className="home-cabinet-choose" style={homelyStyle} role="dialog" aria-label="双方手办柜"><BackButton onClick={()=>setFigureOwner(null)} aria-label="返回家园" /><h2>打开谁的手办柜？</h2><div className="home-resident-choices"><button onClick={()=>setFigureOwner('char')}><UserCircle size={52}/><strong>{char.name}</strong></button><button onClick={()=>setFigureOwner('user')}><UserCircle size={52}/><strong>{userProfile.name||'你'}</strong></button></div></div>:figureOwner&&<HomeFigureStudio key={figureOwner} charId={figureOwner === 'char' ? char.id : undefined} onClose={() => setFigureOwner(null)} startEditing={figureOwner === 'char' ? !charReady : !userReady} />}
    </>;
}
