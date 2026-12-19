import { describe, expect, it } from 'vitest'
import { boundReviewText, diffReviewText, MAX_REVIEW_DIFF_CHARS, type ReviewDiffSegment } from './review-diff'

function rebuild(segments:ReviewDiffSegment[],side:'previous'|'current'){
  return segments
    .filter(segment=>side==='previous'?segment.kind!=='insert':segment.kind!=='delete')
    .map(segment=>segment.text)
    .join('')
}

describe('review diff', () => {
  it('preserves spaces, tabs, newlines and unicode exactly', () => {
    const previous='  主旨：香港買家\n\nHello\tteam,\n\n  Thanks!\n'
    const current='主旨：香港買家\n\nHello\tteam,\n  Thanks!\n\n'
    const diff=diffReviewText(previous,current)
    expect(rebuild(diff.segments,'previous')).toBe(previous)
    expect(rebuild(diff.segments,'current')).toBe(current)
    expect(diff.changed).toBe(true)
    expect(diff.truncated).toBe(false)
  })

  it('marks whitespace-only edits', () => {
    const previous='a  b\n'
    const current='a b\n'
    const diff=diffReviewText(previous,current)
    expect(rebuild(diff.segments,'previous')).toBe(previous)
    expect(rebuild(diff.segments,'current')).toBe(current)
    expect(diff.segments.some(segment=>segment.kind!=='equal'&&segment.whitespaceOnly)).toBe(true)
  })

  it('diffs CJK characters and English words without dropping separators', () => {
    const chinese=diffReviewText('團隊批准版本','團隊已批准版本')
    expect(chinese.segments).toEqual([
      {kind:'equal',text:'團隊',whitespaceOnly:false},
      {kind:'insert',text:'已',whitespaceOnly:false},
      {kind:'equal',text:'批准版本',whitespaceOnly:false},
    ])
    const english=diffReviewText('Hello world','Hello brave world')
    expect(english.segments).toEqual([
      {kind:'equal',text:'Hello ',whitespaceOnly:false},
      {kind:'insert',text:'brave ',whitespaceOnly:false},
      {kind:'equal',text:'world',whitespaceOnly:false},
    ])
  })

  it('handles missing snapshots and multiline edits', () => {
    expect(diffReviewText('','')).toEqual({segments:[],changed:false,truncated:false})
    const added=diffReviewText('','新內容\n')
    expect(added.segments).toEqual([{kind:'insert',text:'新內容\n',whitespaceOnly:false}])
    const removed=diffReviewText('old','')
    expect(removed.segments).toEqual([{kind:'delete',text:'old',whitespaceOnly:false}])
    const previous='Hi team,\n\nCan you confirm the price?\n\nThanks,'
    const current='Hi team,\n\nPlease confirm the price and lead time.\n\nThanks!'
    const edited=diffReviewText(previous,current)
    expect(rebuild(edited.segments,'previous')).toBe(previous)
    expect(rebuild(edited.segments,'current')).toBe(current)
    expect(edited.changed).toBe(true)
  })

  it('bounds long text by code points without splitting emoji', () => {
    const emoji='😀'.repeat(20)
    expect(boundReviewText(emoji,5)).toEqual({text:'😀'.repeat(5),truncated:true})
    expect(boundReviewText(emoji,20)).toEqual({text:emoji,truncated:false})
    const previous=`start ${emoji}`
    const current=`start changed ${emoji}`
    const diff=diffReviewText(previous,current,10)
    expect(diff.truncated).toBe(true)
    expect(rebuild(diff.segments,'previous')).toBe(boundReviewText(previous,10).text)
    expect(rebuild(diff.segments,'current')).toBe(boundReviewText(current,10).text)
    const long='a'.repeat(MAX_REVIEW_DIFF_CHARS+10)
    const samePrefix=diffReviewText(long,long)
    expect(samePrefix.changed).toBe(false)
    expect(samePrefix.truncated).toBe(true)
    expect(rebuild(samePrefix.segments,'current')).toBe('a'.repeat(MAX_REVIEW_DIFF_CHARS))
  })
})
