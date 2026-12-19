import type { Archive } from './session'

// Only resolve a link against the signed-in account's already authorised rooms.
// A URL never requests or grants access to another account's conversation.
export function linkedArchive(archive:Archive,id:string|null):Archive {
  if(!id)return archive
  const match=archive.rooms.find(room=>room.threads.some(thread=>thread.id===id))
  if(!match)return archive
  return {...archive,current:match.brand.id,rooms:archive.rooms.map(room=>
    room===match?{...room,active:id}:room)}
}

export function setChatAddress(id?:string) {
  const url=new URL(window.location.href)
  if(!['http:','https:'].includes(url.protocol))return
  if(id)url.searchParams.set('c',id)
  else url.searchParams.delete('c')
  if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url.href)
}
