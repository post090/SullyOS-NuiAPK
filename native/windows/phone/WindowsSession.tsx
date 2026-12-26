import {useContext,useEffect,useRef} from 'react';
import {OSStatusContext} from '../../../context/osStatus';
import {useOS} from '../../../context/OSContext';
import {AppID} from '../../../types';
import {readActivePets} from '../../../utils/desktopPet/petSubscription';
import {isSelfPet} from '../../../utils/desktopPet/self';
import {MODAL_OPEN_ATTR} from '../../../utils/modalOpenMarker';

const send=(kind:string)=>window.parent.postMessage({kind},location.origin);
export default function WindowsSession(){
    const os=useOS();
    const status=useContext(OSStatusContext);
    const state=useRef(os);
    state.current=os;
    const last=useRef<Record<string,number>>();
    useEffect(()=>{
        if(!os.isDataLoaded)return;
        const old=last.current;
        last.current=os.unreadMessages;
        if(old && Object.entries(os.unreadMessages).some(([id,count])=>count>(old[id]??0)))send('inbox');
    },[os.isDataLoaded,os.unreadMessages]);
    const ready=()=>{
        const {activeApp,isDataLoaded,isLocked,suspendedCall,suspendedDate}=state.current;
        return isDataLoaded&&!isLocked&&activeApp===AppID.Launcher&&status.get().sysOperation.status==='idle'
            &&!suspendedCall&&!suspendedDate&&!document.documentElement.hasAttribute(MODAL_OPEN_ATTR);
    };
    useEffect(()=>{
        const receive=(event:MessageEvent)=>{
            if(event.origin!==location.origin||event.source!==window.parent)return;
            if(event.data?.kind==='back'&&!state.current.isLocked)state.current.handleBack();
            if(event.data?.kind==='dock'){
                if(!ready())return send('busy');
                void readActivePets().then(record=>{
                    if(!ready())send('busy');
                    else if(!record?.enabled||!record.active.some(id=>isSelfPet(id)||state.current.characters.some(c=>c.id===id)))send('no-pet');
                    else send('dock');
                },()=>send('read-error'));
            }
        };
        const key=(e:KeyboardEvent)=>{
            if(e.defaultPrevented||e.isComposing||e.keyCode===229||state.current.isLocked)return;
            if(e.key==='Escape'&&!e.ctrlKey&&!e.shiftKey&&!e.metaKey||e.key==='ArrowLeft'&&e.altKey){
                e.preventDefault();
                if(e.target instanceof HTMLTextAreaElement||e.target instanceof HTMLInputElement){
                    if(e.key==='Escape'){e.target.blur();return;}
                }
                state.current.handleBack();
            }
        };
        window.addEventListener('message',receive);
        window.addEventListener('keydown',key);
        send('ready');
        return ()=>{
            window.removeEventListener('message',receive);
            window.removeEventListener('keydown',key);
        };
    },[]);
    useEffect(()=>send(os.isLocked?'locked':'unlocked'),[os.isLocked]);
    return null;
}
