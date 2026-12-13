import {it,expect} from 'vitest';
import {deriveStations,stationSelection,currentStationModel} from './apiStations';
import {mergeApiConfigUpdate} from './apiConfigNormalize';
import {inspectSlotPresetBinding} from './apiSlots';

it('同名模型按预设绑定，切换协议和令牌上限时保留其他槽位',()=>{
    const config={baseUrl:'https://example.test',model:'same',apiKey:'key',stream:true,temperature:0.3};
    const presets=[{id:'a',name:'A',config},{id:'b',name:'B',config:{...config,apiType:'anthropic' as const,maxTokens:456}}];
    const station=deriveStations(presets,{})[0];
    const patch=stationSelection(station,presets,config,'b')!.patch;
    const next=mergeApiConfigUpdate({...config,emotionApi:config},patch);
    expect(next).toMatchObject({apiType:'anthropic',presetId:'b',maxTokens:456,emotionApi:{model:'same'}});
    expect(inspectSlotPresetBinding(next,presets).status).toBe('bound');
    expect(currentStationModel(station,presets,next)?.presetId).toBe('b');
    const back=mergeApiConfigUpdate(next,stationSelection(station,presets,next,'a')!.patch);
    expect(back.apiType).toBe('openai');
    expect(back.maxTokens).toBeUndefined();
    expect(stationSelection(station,presets,config,'missing')).toBeUndefined();
});
