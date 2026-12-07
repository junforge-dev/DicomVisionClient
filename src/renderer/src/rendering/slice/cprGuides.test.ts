import {expect,it} from 'vitest'
import {guideLabelAnchor, referenceGuide, sectionGuide} from './cprGuides'
import type {Matrix4,SliceGeometry} from './protocol'

// Non-isotropic voxels, nonzero LPS origin; depth coordinate is millimeters.
const inverse:Matrix4=[[1/3,0,0,1],[0,.5,0,-1.5],[0,0,1,-20],[0,0,0,1]]
const plane:SliceGeometry={width:11,height:13,patientToPixel:inverse,pixelToPatient:null,spacing:[3,2],frameOfReferenceUid:'1'}
it('distinguishes in-plane, end-on and oblique lines using the discrete reference slice',()=>{
  const project=(x:number,z:number,depth=20)=>referenceGuide(plane,4,[12,15,depth],[x,0,z],20)!
  const g=project(1,0)
  expect(g.center).toEqual([5,6]);expect(g.a[0]).toBeCloseTo(5-10/3); expect(g.b[0]).toBeCloseTo(5+10/3)
  expect(g.kind).toBe('line')
  expect(project(0,1,22).kind).toBe('point')
  expect(project(1,0,22.01).kind).toBe('projection')
  expect(project(0,1,24)).toMatchObject({kind:'projection',onPlane:false})
  expect(project(Math.SQRT1_2,Math.SQRT1_2)).toMatchObject({kind:'projection',onPlane:true})
})
it('uses physical slab depth and crops wide section guides rather than squashing them',()=>{
  expect(sectionGuide(plane,18,8)).toEqual({left:2,right:8,center:6,bounds:[4,8],clipped:false})
  expect(sectionGuide(plane,40,0)).toEqual({left:0,right:10,center:6,bounds:[],clipped:true})
  expect(sectionGuide(plane,18,30)?.bounds).toEqual([])
})
it('labels the visible part when a sampling line crosses the edge; invisible lines get no label',()=>{
  expect(guideLabelAnchor([-50,10],[10,10],100,80)).toEqual([expect.closeTo(5,10),10])
  expect(guideLabelAnchor([-50,90],[10,90],100,80)).toBeNull()
  expect(guideLabelAnchor([5,5],[5,5],100,80)).toEqual([5,5])
  expect(guideLabelAnchor([-10,5],[-10,5],100,80)).toBeNull()
})
