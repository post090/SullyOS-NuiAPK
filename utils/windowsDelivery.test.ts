import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {windowsDelivery,windowsSubscription} from './windowsDelivery';
import {initialPrefs,settingsKey} from '../native/windows/phone/windowFrame';
import {privateLocalExcluded} from './userSpaceBackup';

const device=new Map<string,string>();
beforeEach(()=>{
    device.clear();
    vi.stubGlobal('localStorage',{getItem:device.get.bind(device),setItem:device.set.bind(device)});
});
afterEach(()=>{vi.unstubAllGlobals();});

it('does not silently claim another device’s push endpoint',()=>{
    const mobile={exists:true,endpoint:'poll:android',updatedAt:11};
    expect(windowsDelivery(true,mobile).otherDevice).toBe(true);
    for(const other of [mobile,{...mobile,endpoint:null},null]){
        expect(()=>windowsSubscription(other)).toThrow();
        expect(windowsDelivery(true,other).hasSubscription).toBe(false);
    }
});
it('uses an existing Worker pull channel without asking WebView2 for Web Push',()=>{
    const noPush={exists:false,endpoint:null,updatedAt:null};
    const newEndpoint=windowsSubscription(noPush);
    expect(newEndpoint.endpoint).toMatch(/^poll:windows:[a-f0-9-]{36}$/);
    const existing={exists:true,endpoint:newEndpoint.endpoint,updatedAt:22};
    expect(windowsSubscription(existing)).toEqual(newEndpoint);
    expect(windowsDelivery(true,existing)).toMatchObject({hasSubscription:true,transport:'desktop-poll'});
    expect(windowsDelivery(false,null).hasSubscription).toBe(false);
    expect(()=>windowsSubscription(noPush,undefined,true)).toThrow('登记这台电脑');
    device.clear();
    expect(()=>windowsSubscription(existing,undefined,true)).toThrow('其他接收设备');
    expect(()=>windowsSubscription(existing,'other',true)).toThrow('其他接收设备');
});
it('leaves window and receiver preferences on the original computer',()=>{
    expect(privateLocalExcluded('nui:win:receiver:v1')).toBe(true);
    expect(privateLocalExcluded(settingsKey)).toBe(true);
});
it('keeps the actual scale below the old floor and drops the obsolete border flag without losing switches',()=>{
    const settings={percent:53.8125,position:[-836,92],quiet:true,listen:true,pinned:true};
    device.set(settingsKey,JSON.stringify({...settings,clear:true}));
    expect(initialPrefs()).toEqual(settings);
    device.set(settingsKey,JSON.stringify({...settings,percent:-15,position:[2**34,50]}));
    expect(initialPrefs()).toEqual({...settings,percent:100,position:undefined});
});
