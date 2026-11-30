// Desktop Clear also supersamples 1× monitors. A device-pixel-ratio cap alone
// left those displays rendering the same number of pixels as Balanced.
// Refined doubles down: fixed 2× supersample on desktop, up to 4× density on touch.
export function roomPixelRatio(quality,deviceRatio,coarse=false){
 const dpr=Number.isFinite(deviceRatio)&&deviceRatio>0?deviceRatio:1;
 if(coarse)return Math.min(dpr,quality==='refined'?4:quality==='clear'?3:quality==='balanced'?2:1.5);
 if(quality==='refined')return 2;
 if(quality==='clear')return 1.5;
 return Math.min(dpr,quality==='balanced'?1:.75);
}

// 待机小人要不要让渲染循环续帧。均衡/清晰档待机也在呼吸，在场就一直画；
// 省电档（motion 关）和「减少动态效果」待机不呼吸，只在还有没演完的动作时续帧，演完照常停绘。
export function idleResidentsKeepDrawing(present,busy,motion,reducedMotion){
 return !!present&&(!!busy||!!motion&&!reducedMotion);
}

// Keep the same daylight composition on phones; spend on one cached window
// shadow instead of a second full-scene outline pass or multiple shadow maps.
// Clear and Refined keep outlines and the key shadow everywhere: the toon
// look depends on them, and self/inter-object shadows sell the furniture.
// Eco pauses outlines entirely; Balanced keeps them on desktop only.
export function roomLightBudget(quality,coarse=false,overview=false){
 const high=quality==='refined'||quality==='clear';
 return {windows:overview?0:high&&!coarse?2:1,
  keyShadow:!overview&&quality!=='eco'&&(high||!coarse),
  shadowSize:high?2048:1024,
  outline:!overview&&(high||!coarse&&quality!=='eco'),
  // 场景 AO：接触阴影后处理（半分辨率深度 + 人物蒙版 + 全屏合成），
  // 只在清晰与精致档开；省电、均衡档跳过。
  ao:!overview&&high};
}
