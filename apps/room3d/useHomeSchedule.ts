import {useEffect,useRef,useState} from 'react';
import type {CharacterProfile,ScheduleSlot} from '../../types';
import type {HomeEditor} from './editor.js';
import {getDailyScheduleForChar} from '../../utils/dailySchedule';
import {homePresence} from '../../utils/homePresence';
import {isScheduleFeatureOn} from '../../utils/scheduleFeature';
import {getCurrentScheduleSlotIndex} from '../../utils/scheduleTime';
import {chooseHomeAction} from '../../utils/homeAutonomy';
import {readHomeVisits,presentHomeVisit,HOME_VISITS_EVENT} from '../../utils/homeVisits';
import {getVoyageDailySchedule} from '../../utils/voyage/life';
import {observeTodaySchedule} from '../../hooks/useTodaySchedule';

export function useHomeSchedule(editor:HomeEditor|undefined,character:CharacterProfile|undefined,ready:boolean,suspended:boolean){
 const [away,setAway]=useState(false),[plan,setPlan]=useState<{key:string;roomId:string;activity:string}>();
 const [currentSchedule,setCurrentSchedule]=useState<Pick<ScheduleSlot,'startTime'|'activity'>|null>(null);
 const latest=useRef(character);latest.current=character;
 const attempted=useRef(new Set<string>());
 useEffect(()=>()=>{editor?.finishAutonomousAction?.();},[editor,plan?.key]);
 useEffect(()=>{
  setCurrentSchedule(null);
  if(!editor||!character||suspended){setPlan(undefined);return;}
  let cancelled=false,first=true,revision=0;
  const refresh=async()=>{
   if(document.hidden)return;
   const char=latest.current!, now=new Date(), enabled=isScheduleFeatureOn(char), request=++revision;
   let schedule,visit;
   try{
    schedule=await (enabled ? getDailyScheduleForChar(char,now) : getVoyageDailySchedule(char.id,now));
    if(cancelled||request!==revision)return;
    if(!schedule?.voyage)visit=presentHomeVisit(await readHomeVisits(),char.id);
   }catch{
    if(cancelled||request!==revision)return;
    setPlan(undefined);setCurrentSchedule(null);
    editor.setScheduleLabel('日程或串门记录读取失败');
    return;
   }
   if(cancelled||request!==revision||document.hidden)return;
   if(schedule?.voyage||visit){
    editor.setResidentRoom(null,first);first=false;
    editor.setScheduleLabel(schedule?.voyage ? char.name+' 正在'+schedule.voyage.destination+'旅行' : char.name+' 正在串门');
    setCurrentSchedule(null);setAway(true);setPlan(undefined);
    return;
   }
   const position=enabled?homePresence(schedule,char,now):undefined;
   const slot=enabled&&schedule?schedule.slots[getCurrentScheduleSlotIndex(schedule.slots,char,now)]:undefined;
   editor.setResidentRoom(position?.kind==='home'?position.roomId:position?.kind==='away'?null:undefined,first);first=false;
   editor.setScheduleLabel(slot?char.name+'　'+slot.startTime+' '+slot.activity:'');
   setCurrentSchedule(slot?{startTime:slot.startTime,activity:slot.activity}:null);
   setAway(position?.kind==='away');
   setPlan(position?.kind==='home'&&slot?{key:`${schedule!.date}:${slot.startTime}:${position.roomId}:${slot.activity}`,roomId:position.roomId,activity:slot.activity}:undefined);
  };
  void refresh();
  const timer=setInterval(refresh,60000);
  const unsubscribe=observeTodaySchedule(character.id,refresh);
  window.addEventListener(HOME_VISITS_EVENT,refresh);
  return()=>{cancelled=true;clearInterval(timer);unsubscribe();window.removeEventListener(HOME_VISITS_EVENT,refresh);};
 },[editor,suspended,character?.id,character?.scheduleFeatureEnabled,character?.scheduleStyle,character?.customTimezone,character?.customTimezoneEnabled]);
 useEffect(()=>{
  if(!editor||!ready||suspended||!plan)return;
  const run=()=>{
   if(document.hidden||attempted.current.has(plan.key)||editor.getState?.().autonomy===false)return;
   const scene=editor.getHomeScene();if(!scene.present||scene.roomId!==plan.roomId||scene.busy)return;
   const action=chooseHomeAction(plan.activity,scene.actions);if(!action){attempted.current.add(plan.key);return;}
   editor.performHomeAction(action.id,'local');
   // Once per slot: manual interruptions never cause an immediate restart.
   attempted.current.add(plan.key);
  };
  run();const timer=setInterval(run,15000);return()=>clearInterval(timer);
 },[editor,ready,suspended,plan?.key]);
 return {away,currentSchedule};
}
