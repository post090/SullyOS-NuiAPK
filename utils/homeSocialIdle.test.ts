// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {HomeEditor} from '../apps/room3d/editor.js';
import {useHomeSocialLife} from '../apps/room3d/useHomeSocialLife';
import {useHomeVisits} from '../apps/room3d/useHomeVisits';
import {DB} from './db';
import {reconcileHomeVisits} from './homeVisits';

vi.mock('./db',()=>({DB:{ getCharacter: vi.fn(async(id:string)=>({id})) }}));
vi.mock('./homeVisits',()=>({HOME_VISITS_EVENT:'visits',reconcileHomeVisits:vi.fn(async()=>[])}));
const action=vi.fn();
let present:string[];
const editor={
    getState:()=>({autonomy:true}), isSocialReplyBusy:()=>false,
    getHomeScene:()=>({present:true,busy:true}),
    getPresentResidents:()=>present.map(id=>({id})),
    getGuestActions:()=>[{id:'stand',kind:'stand'}],
    performGuestAction:action,
} as unknown as HomeEditor;
const onError=vi.fn();
function Harness(){
    useHomeSocialLife(editor,'owner',true,onError);
    useHomeVisits(editor,'owner',true,[],[],onError);
    return null;
}
let root:ReturnType<typeof createRoot>;
const advance=async(ms:number)=>{await act(async()=>vi.advanceTimersByTimeAsync(ms));};
beforeEach(async()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.useFakeTimers();
    vi.clearAllMocks();
    present=['user','owner'];
    root=createRoot(document.createElement('div'));
    await act(async()=>root.render(React.createElement(Harness)));
});
afterEach(()=>{
    act(()=>root.unmount());
    vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();
});
it('没有访客时不读档案，客人到行动时才读取，隐藏时暂停访客检查',async()=>{
    await advance(60000);
    expect(DB.getCharacter).not.toHaveBeenCalled();
    present.push('guest');
    await advance(6000);
    expect(DB.getCharacter).not.toHaveBeenCalled();
    await advance(16000);
    expect(DB.getCharacter).toHaveBeenCalledTimes(2);
    expect(action).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalledWith('guest','stand');
    const reads=vi.mocked(reconcileHomeVisits).mock.calls.length;
    vi.spyOn(document,'hidden','get').mockReturnValue(true);
    await advance(60000);
    expect(DB.getCharacter).toHaveBeenCalledTimes(2);
    expect(reconcileHomeVisits).toHaveBeenCalledTimes(reads);
    expect(onError).not.toHaveBeenCalled();
});
it('读取角色期间访客离开，不再操作原访客',async()=>{
    present.push('guest');
    vi.mocked(DB.getCharacter).mockImplementationOnce(async()=>{present=['owner'];return undefined;});
    await advance(24000);
    expect(DB.getCharacter).toHaveBeenCalledTimes(2);
    expect(action).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
});
