import React, {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {useOS} from '../../context/OSContext';
import Home3DEntry from './Home3DEntry';
import HomeFigureStudio from '../../components/character/HomeFigureStudio';
import {isHomeDefinition} from './homeDefinition';
import {isScheduleFeatureOn, generateDailyScheduleForChar, isScheduleGeneratingFor, subscribeScheduleGenerating} from '../../utils/scheduleGenerator';
import {useTodaySchedule} from '../../hooks/useTodaySchedule';
import {useLocalBackHandler} from '../../hooks/useLocalBackHandler';
import {useModalOpenMarker} from '../../utils/modalOpenMarker';
import {resolveGlobalMainApi, isRunnableLlmApi} from '../../utils/apiSlots';
import {trackEvent} from '../../utils/analytics';
import {hasHomeSchedulePositions} from '../../utils/homeSchedule';
import {createStarterHome} from './starterHome.js';
import {HomePalettePicker} from './HomePalettePicker';
import {useGeneration} from '../../hooks/useGeneration';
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
    const [entered, setEntered] = useState<string>();
    const skipSchedule = !!char && entered === char.id;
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
        if (ready) setEntered(char.id);
    }, [ready,char?.id]);
    const generation = useGeneration('home-schedule:' + char?.id, {onSettled: outcome => {
        if (outcome === 'done') reload();
    }});
    const generating = useSyncExternalStore(subscribeScheduleGenerating, () => isScheduleGeneratingFor(char), () => false);
    const regenerate = () => {
        if (!char || generating || generation.running) return;
        if (!isRunnableLlmApi(apiConfig)) {setError('请先设置主对话接口地址和模型'); return;}
        setError('');
        return generation.run(repair ? '正在补全房间位置' : '正在生成日程', async gen => {
            try {
                const result = await generateDailyScheduleForChar(char, userProfile, apiConfig, true, gen.signal);
                gen.signal.throwIfAborted();
                if (!result && isScheduleGeneratingFor(char)) {gen.continuesInCloud = true; return;}
                if (!result) throw Error('日程未生成，请稍后再试。');
                if (!hasHomeSchedulePositions(result, char)) throw Error('部分日程缺少房间。请重新补全位置。');
                trackEvent(repair ? '家园补全日程位置' : '家园生成日程');
                if (!result.voyage) markAmsgStateDirty({char, userProfile, groups, realtimeConfig});
                if (alive.current) setEntered(char.id);
            } catch (e) {
                if (!gen.signal.aborted) trackEvent(repair ? '家园补全日程位置失败' : '家园生成日程失败');
                throw e;
            }
        });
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
                    {!generating && !generation.running && <p className="home-onboarding-footnote">{repair ? '保留今日安排，调用一次模型' : '调用一次模型'}</p>}
                    <button type="button" className="home-definition-submit" disabled={generation.running || generating} onClick={() => void regenerate()}>
                        {generation.running ? generation.label : generating ? '正在生成日程…' : generation.failure ? '重试' : repair ? '补全房间位置' : '生成今日日程'}
                    </button>
                    {generation.running && generation.canStop && <button type="button" className={button} onClick={generation.stop}>停止</button>}
                    {generation.failure && !generating && !error && <p role="alert" className="mt-4 text-sm text-red-700">{generation.failure.title} {generation.failure.action}</p>}
                </>}
                <button className={button} disabled={busy} onClick={() => setEntered(char.id)}>稍后再说，先进入家园</button></>}
            {error && <div role="alert" className="mt-4 text-sm text-red-700">{error}</div>}
            {(error || current?.status === 'error') && <button className={button} disabled={busy} onClick={() => {setError(''); reload();}}>重新检查</button>}
        </div></section>;
    }
    if(!hasRooms&&charReady&&userReady)gate=<section className="home-definition" style={homelyStyle}><div className="home-definition-content"><BackButton onClick={props.onBack} /><HomePalettePicker busy={busy} onChoose={id=>void choosePalette(id)}/>{error&&<p role="alert">{error}</p>}</div></section>;
    return <><Home3DEntry {...props} suspended={props.suspended||figureOwner!==null} user={userProfile} api={apiConfig} conversationContext={{groups,realtimeConfig}} residents={residents} formStyle={homelyStyle} beforeEnter={gate} onFigures={() => setFigureOwner(homely?'char':'choose')} />
        {figureOwner==='choose'?<div className="home-cabinet-choose" style={homelyStyle} role="dialog" aria-label="双方手办柜"><BackButton onClick={()=>setFigureOwner(null)} aria-label="返回家园" /><h2>打开谁的手办柜？</h2><div className="home-resident-choices"><button onClick={()=>setFigureOwner('char')}><UserCircle size={52}/><strong>{char.name}</strong></button><button onClick={()=>setFigureOwner('user')}><UserCircle size={52}/><strong>{userProfile.name||'你'}</strong></button></div></div>:figureOwner&&<HomeFigureStudio key={figureOwner} charId={figureOwner === 'char' ? char.id : undefined} onClose={() => setFigureOwner(null)} startEditing={figureOwner === 'char' ? !charReady : !userReady} />}
    </>;
}
