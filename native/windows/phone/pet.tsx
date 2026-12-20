import '../../../utils/installUserSpace';
import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {DB} from '../../../utils/db';
import {readActivePets} from '../../../utils/desktopPet/petSubscription';
import {isSelfPet,selfPetCharacter} from '../../../utils/desktopPet/self';
import {defaultUserProfile} from '../../../utils/defaultProfiles';
import {stagePet,type Motion,type PetState} from '../../../utils/desktopPet/state';
import {usePetLooks} from '../../../utils/desktopPet/usePetLooks';
import type {CharacterProfile} from '../../../types';
import PetFigure from '../../../components/desktopPet/PetFigure';
import '../../../components/desktopPet/desktopPet.css';
import './pet.css';

type Selected={people:CharacterProfile[],state:PetState};
const signal=(kind:string)=>window.parent.postMessage({kind},location.origin);
async function selection():Promise<Selected|undefined>{
    const state=await readActivePets();
    if(!state?.enabled)return;
    const people:CharacterProfile[]=[];
    for(const id of state.active){
        const char=isSelfPet(id)?selfPetCharacter(await DB.getUserProfile()??defaultUserProfile):await DB.getCharacter(id);
        if(char)people.push(char);
    }
    if(!people.length)return;
    return {state,people};
}
function Cast({state,people}:Selected){
    const {characters}=usePetLooks(people,{stillIds:state.stillIds});
    const [pose,setPose]=useState<{motion:Motion,seq:number}>({motion:'idle',seq:0});
    const [quiet,setQuiet]=useState(true);
    const play=(motion:Motion)=>setPose(old=>({motion,seq:old.seq+1}));
    useEffect(()=>{
        const receive=(event:MessageEvent)=>{
            if(event.origin!==location.origin||event.source!==parent)return;
            switch(event.data?.kind){
                case 'quiet':setQuiet(!!event.data.enabled);play('idle');break;
                case 'start':play('observe');break;
                case 'permission':play('tilt');break;
                case 'stop':play('wave');break;
                case 'cancel':play('sigh');break;
            }
        };
        window.addEventListener('message',receive);
        signal('pet-ready');
        return ()=>window.removeEventListener('message',receive);
    },[]);
    return <div className="pet-cast">
        {characters.map(char=><button key={char.id} type="button" className="pet-actor" aria-label={char.name}
            onClick={()=>{if(!quiet)play('happy');}} onDoubleClick={()=>signal('home')}>
            <PetFigure char={stagePet(char,state)} animate={!quiet} showEffects={!quiet} motion={pose.motion} motionSeq={pose.seq}/>
        </button>)}
    </div>;
}
function Pet(){
    const [target,setTarget]=useState<Selected>();
    const [failed,setFailed]=useState(false);
    useEffect(()=>{
        void selection().then(result=>{if(result)setTarget(result);else setFailed(true);},()=>setFailed(true));
    },[]);
    if(failed)return <button className="empty" type="button" onClick={()=>signal('home')}>回到手机</button>;
    return target?<Cast {...target}/>:<div role="status">读取中…</div>;
}
createRoot(document.getElementById('companion')!).render(<Pet/>);
