'use client'

import { useSyncExternalStore } from 'react'
import { GuidedWorkspace } from '../live/conversation/guided/workspace'
import type { ProjectData } from '../live/conversation/guided/model'
import rice from './rice.jpg'

const subscribe=()=>()=>{}
const inBrowser=()=>true
const server=()=>false

export function StudioPreview({projects}:{projects:ProjectData[]}){
  const mounted=useSyncExternalStore(subscribe,inBrowser,server)
  if(!mounted)return <p>BuyerOS Studio…</p>
  const photo=typeof rice==='string'?rice:(rice as unknown as {src?:string}).src
  return <GuidedWorkspace projects={projects} actor="local-review" workspace="sample"
    user="Willy Lai" photo={photo}/>
}
