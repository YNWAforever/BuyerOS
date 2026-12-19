export const MAX_REVIEW_DIFF_CHARS = 8000

const MAX_EDIT_DISTANCE = 500
const TOKENS = /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*|[^\s]/gu

export type ReviewDiffKind = 'equal'|'delete'|'insert'
export type ReviewDiffSegment = {
  kind:ReviewDiffKind
  text:string
  whitespaceOnly:boolean
}
export type ReviewTextDiff = {
  segments:ReviewDiffSegment[]
  changed:boolean
  truncated:boolean
}
export type BoundedText = {text:string;truncated:boolean}

export function boundReviewText(text:string,limit=MAX_REVIEW_DIFF_CHARS):BoundedText{
  const cap=Number.isFinite(limit)?Math.max(0,Math.floor(limit)):MAX_REVIEW_DIFF_CHARS
  if(text.length<=cap)return {text,truncated:false}
  let units=0
  let points=0
  while(units<text.length&&points<cap){
    const code=text.charCodeAt(units)
    units+=code>=0xD800&&code<=0xDBFF&&units+1<text.length?2:1
    points+=1
  }
  return {text:text.slice(0,units),truncated:units<text.length}
}

function tokenize(text:string){
  return text.match(TOKENS)??[]
}

function myersDiff(previous:string[],current:string[]):ReviewDiffKind[]|null{
  if(!previous.length)return current.map(()=> 'insert')
  if(!current.length)return previous.map(()=> 'delete')
  const maxDistance=Math.min(MAX_EDIT_DISTANCE,previous.length+current.length)
  if(Math.abs(previous.length-current.length)>maxDistance)return null
  const offset=maxDistance+1
  const furthest=new Int32Array(2*maxDistance+3)
  const trace:Int32Array[]=[]
  let found=-1
  for(let distance=0;distance<=maxDistance;distance++){
    trace.push(furthest.slice())
    for(let diagonal=-distance;diagonal<=distance;diagonal+=2){
      let oldIndex:number
      if(diagonal===-distance||(diagonal!==distance&&
        furthest[offset+diagonal-1]<furthest[offset+diagonal+1])){
        oldIndex=furthest[offset+diagonal+1]
      }else{
        oldIndex=furthest[offset+diagonal-1]+1
      }
      let newIndex=oldIndex-diagonal
      while(oldIndex<previous.length&&newIndex<current.length&&previous[oldIndex]===current[newIndex]){
        oldIndex+=1
        newIndex+=1
      }
      furthest[offset+diagonal]=oldIndex
      if(oldIndex>=previous.length&&newIndex>=current.length){
        found=distance
        break
      }
    }
    if(found>=0)break
  }
  if(found<0)return null
  const ops:ReviewDiffKind[]=[]
  let oldIndex=previous.length
  let newIndex=current.length
  for(let distance=found;distance>0;distance--){
    const previousFurthest=trace[distance]
    const diagonal=oldIndex-newIndex
    let previousDiagonal:number
    if(diagonal===-distance||(diagonal!==distance&&
      previousFurthest[offset+diagonal-1]<previousFurthest[offset+diagonal+1])){
      previousDiagonal=diagonal+1
    }else{
      previousDiagonal=diagonal-1
    }
    const previousX=previousFurthest[offset+previousDiagonal]
    const previousY=previousX-previousDiagonal
    while(oldIndex>previousX&&newIndex>previousY){
      ops.push('equal')
      oldIndex-=1
      newIndex-=1
    }
    if(oldIndex===previousX){
      ops.push('insert')
      newIndex-=1
    }else{
      ops.push('delete')
      oldIndex-=1
    }
  }
  while(oldIndex>0&&newIndex>0){
    ops.push('equal')
    oldIndex-=1
    newIndex-=1
  }
  ops.reverse()
  return ops
}

function diffTokens(previous:string[],current:string[]):ReviewDiffKind[]{
  let prefix=0
  while(prefix<previous.length&&prefix<current.length&&previous[prefix]===current[prefix])prefix+=1
  let suffix=0
  while(suffix<previous.length-prefix&&suffix<current.length-prefix&&
    previous[previous.length-1-suffix]===current[current.length-1-suffix])suffix+=1
  const oldMiddle=previous.slice(prefix,previous.length-suffix)
  const newMiddle=current.slice(prefix,current.length-suffix)
  const middle=myersDiff(oldMiddle,newMiddle)??[
    ...oldMiddle.map(():ReviewDiffKind=> 'delete'),
    ...newMiddle.map(():ReviewDiffKind=> 'insert'),
  ]
  const ops:ReviewDiffKind[]=[]
  for(let index=0;index<prefix;index++)ops.push('equal')
  for(const op of middle)ops.push(op)
  for(let index=0;index<suffix;index++)ops.push('equal')
  return ops
}

export function diffReviewText(previous:string,current:string,limit=MAX_REVIEW_DIFF_CHARS):ReviewTextDiff{
  const oldBound=boundReviewText(previous,limit)
  const newBound=boundReviewText(current,limit)
  const oldTokens=tokenize(oldBound.text)
  const newTokens=tokenize(newBound.text)
  const ops=diffTokens(oldTokens,newTokens)
  const segments:ReviewDiffSegment[]=[]
  let oldIndex=0
  let newIndex=0
  function append(kind:ReviewDiffKind,text:string){
    if(!text)return
    const last=segments[segments.length-1]
    if(last&&last.kind===kind){
      last.text+=text
      if(kind!=='equal')last.whitespaceOnly=/^\s+$/.test(last.text)
      return
    }
    segments.push({kind,text,whitespaceOnly:kind!=='equal'&&/^\s+$/.test(text)})
  }
  for(const op of ops){
    if(op==='equal'){
      append('equal',oldTokens[oldIndex])
      oldIndex+=1
      newIndex+=1
    }else if(op==='delete'){
      append('delete',oldTokens[oldIndex])
      oldIndex+=1
    }else{
      append('insert',newTokens[newIndex])
      newIndex+=1
    }
  }
  return {
    segments,
    changed:segments.some(segment=>segment.kind!=='equal'),
    truncated:oldBound.truncated||newBound.truncated,
  }
}
