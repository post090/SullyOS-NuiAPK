// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot} from 'react-dom/client';import {it,expect,vi} from 'vitest';import {useHomeSchedule} from '../apps/room3d/useHomeSchedule';
import type {HomeEditor} from '../apps/room3d/editor.js';
import type {CharacterProfile} from '../types';
const m=vi.hoisted(()=>({load:vi.fn(),voyage:vi.fn(),presence:vi.fn(),visit:vi.fn(),enabled:vi.fn(()=>true)}));
vi.mock('./dailySchedule',()=>({getDailyScheduleForChar:m.load}));vi.mock('./homePresence',()=>({homePresence:m.presence}));vi.mock('./scheduleFeature',()=>({isScheduleFeatureOn:m.enabled}));vi.mock('./scheduleTime',()=>({getCurrentScheduleSlotIndex:()=>0}));
vi.mock('./voyage/life',()=>({getVoyageDailySchedule:m.voyage}));
vi.mock('./homeVisits',()=>({readHomeVisits:async()=>[],presentHomeVisit:m.visit,HOME_VISITS_EVENT:'home-visits-changed'}));
it('restores the scheduled room on reentry, and publishes the current activity',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 m.load.mockResolvedValue({date:'test',slots:[{startTime:'09:00',activity:'阅读'}]});m.presence.mockReturnValue({kind:'home',roomId:'study'});
 const editor:any={setResidentRoom:vi.fn(),setScheduleLabel:vi.fn(),finishAutonomousAction:vi.fn()};const char:any={id:'c',name:'C'};
 function Harness({suspended}:{suspended:boolean}){useHomeSchedule(editor,char,false,suspended);return null;}
 const host=document.createElement('div'),root=createRoot(host);
 try{await act(async()=>root.render(React.createElement(Harness,{suspended:false})));expect(editor.setResidentRoom).toHaveBeenLastCalledWith('study',true);expect(editor.setScheduleLabel).toHaveBeenLastCalledWith('C · 09:00 阅读');
 await act(async()=>root.render(React.createElement(Harness,{suspended:true})));editor.setResidentRoom.mockClear();
 await act(async()=>root.render(React.createElement(Harness,{suspended:false})));expect(editor.setResidentRoom).toHaveBeenLastCalledWith('study',true);
 }finally{await act(async()=>root.unmount());}
});

it.each([true,false])('registered travel outranks a home visit when normal schedules are %s',async enabled=>{
 Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
 m.enabled.mockReturnValue(enabled);m.visit.mockReturnValue({kind:'visit'});
 m.load.mockReset();m.voyage.mockReset();
 const schedule={voyage:{destination:'湖城'},slots:[]};
 m.load.mockResolvedValue(schedule);m.voyage.mockResolvedValue(schedule);
 const editor={setResidentRoom:vi.fn(),setScheduleLabel:vi.fn(),finishAutonomousAction:vi.fn()};
 const char:CharacterProfile={id:'traveler',name:'旅行者',avatar:'',systemPrompt:'',description:'',memories:[]};
 function Harness(){useHomeSchedule(editor as unknown as HomeEditor,char,false,false);return null;}
 const root=createRoot(document.createElement('div'));
 try {
  await act(async()=>root.render(React.createElement(Harness)));
  expect(editor.setResidentRoom).toHaveBeenLastCalledWith(null,true);
  expect(editor.setScheduleLabel).toHaveBeenLastCalledWith('旅行者 正在湖城旅行');
  expect(m.load).toHaveBeenCalledTimes(enabled?1:0);
  expect(m.voyage).toHaveBeenCalledTimes(enabled?0:1);
 } finally {await act(async()=>root.unmount());m.enabled.mockReturnValue(true);m.visit.mockReset();}
});
