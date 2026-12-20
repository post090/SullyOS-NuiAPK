// @vitest-environment jsdom
import {act,createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {AppID} from '../../../types';
import {SELF_PET_ID} from '../../../utils/desktopPet/self';
import WindowsSession from './WindowsSession';

const read=vi.hoisted(()=>vi.fn());
vi.mock('../../../utils/desktopPet/petSubscription',()=>({readActivePets:read}));
vi.mock('../../../context/OSContext',()=>({useOS:()=>({
    activeApp:AppID.Launcher,isDataLoaded:true,characters:[],sysOperation:{status:'idle'},
    isLocked:false,unreadMessages:{},
})}));

it.each([
    [SELF_PET_ID,'dock'],
    ['deleted-contact','no-pet'],
])('checks the Windows pet roster for %s before replacing the phone',async (id,reply)=>{
    read.mockResolvedValue({enabled:true,active:[id]});
    const post=vi.spyOn(window.parent,'postMessage').mockImplementation(()=>{});
    const root=createRoot(document.createElement('div'));
    try{
        await act(async()=>root.render(createElement(WindowsSession)));
        await act(async()=>{
            window.dispatchEvent(new MessageEvent('message',{origin:location.origin,source:window.parent,data:{kind:'dock'}}));
        });
        expect(post).toHaveBeenLastCalledWith({kind:reply},location.origin);
    }finally{
        await act(async()=>root.unmount());
        post.mockRestore();
    }
});
