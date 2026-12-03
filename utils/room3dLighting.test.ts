import {describe,it,expect} from 'vitest';
import {roomLightBudget} from '../apps/room3d/renderQuality.js';
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three';
import { addOutlineShells, disposeOutlineShells } from '../apps/room3d/outlineShell.js';

describe('room lighting work limits',()=>{
 it('draws the frame outline but skips the glass group of the same furniture mesh',()=>{
  const frame=new MeshBasicMaterial(),glass=new MeshBasicMaterial({transparent:true,opacity:.3});
  const mesh=new Mesh(new BoxGeometry(),[frame,glass]);
  try {
   addOutlineShells(mesh);
   const shell=mesh.children[0] as Mesh<BoxGeometry,MeshBasicMaterial[]>;
   expect(shell.material.map(material=>material.visible)).toEqual([true,false]);
   expect(mesh.material[1]).toBe(glass);
   expect(glass.visible).toBe(true);
  }finally{disposeOutlineShells();mesh.geometry.dispose();frame.dispose();glass.dispose();}
 });
 it('keeps a window shadow in power-saving mode without the extra outline scene pass',()=>{
  for(const touch of [false,true])expect(roomLightBudget('eco',touch)).toMatchObject({windows:1,keyShadow:false,outline:false});
 });
 it('caps all touch presets at one shadowed source, with outlines and key shadow only on Clear',()=>{
  for(const quality of ['eco','balanced'])expect(roomLightBudget(quality,true)).toMatchObject({windows:1,keyShadow:false,outline:false});
  expect(roomLightBudget('clear',true)).toMatchObject({windows:1,keyShadow:true,outline:true,shadowSize:2048});
 });
 it('spends additional passes only on desktop quality modes and skips them in overview',()=>{
  expect(roomLightBudget('balanced')).toMatchObject({windows:1,keyShadow:true,outline:true,shadowSize:1024});
  expect(roomLightBudget('clear')).toMatchObject({windows:2,keyShadow:true,outline:true,shadowSize:2048});
  for(const quality of ['eco','balanced','clear'])expect(roomLightBudget(quality,false,true)).toMatchObject({windows:0,keyShadow:false,outline:false});
 });
});
