'use client'

import { ArrowLeftRight, Bookmark, BookOpen, Check, CircleHelp, Mail } from 'lucide-react'
import type { Buyer, Lang } from './model'
import { channelLabel, type PackSource } from './playbook-pack'
import './shortlist.css'

type ShortlistProps = {
  lang: Lang
  buyers: Buyer[]
  selected: string[]
  onSelect: (ids: string[]) => void
  onEvidence: (id: string) => void
  onDraft: (id: string) => void
  onSave: () => void
  saved: boolean
  activeId?: string
  temporary?: boolean
  canWrite?:boolean
  playbook?: PackSource
}

export function Shortlist({
  lang, buyers, selected, onSelect, onEvidence, onDraft, onSave, saved, activeId, temporary, canWrite=true, playbook,
}: ShortlistProps) {
  const zh = lang === 'zh'
  const byId = new Map(buyers.map(buyer => [buyer.id, buyer]))
  const ids = [...new Set(selected)].filter(id => byId.has(id))
  const alternatives = buyers.filter(buyer => !ids.includes(buyer.id))
  const title = zh ? '候選買家' : 'Shortlist'
  const evidence = zh ? '睇依據' : 'Evidence'
  const swap = zh ? '換一間' : 'Swap'
  const draft = zh ? '寫信' : 'Draft email'

  if (!ids.length) return null
  const primary = activeId && ids.includes(activeId) ? activeId : ids[0]

  return (
    <section className="bos-shortlist" aria-label={title} lang={zh ? 'zh-HK' : 'en'}>
      <header className="bos-shortlist__header">
        <h3>{title} <span>{ids.length}</span></h3>
        {!canWrite?<span>{zh?'只供檢視':'View only'}</span>:temporary ? (
          <span className="bos-shortlist__temporary">
            {zh ? '無痕對話 · 不儲存' : 'Temporary chat · not saved'}
          </span>
        ) : (
          <button type="button" onClick={onSave} disabled={saved} aria-live="polite">
            {saved ? <Check aria-hidden size={15} /> : <Bookmark aria-hidden size={15} />}
            {saved ? (zh ? '已儲存' : 'Saved') : (zh ? '儲存名單' : 'Save shortlist')}
          </button>
        )}
      </header>
      <ol className="bos-shortlist__rows" role="list">
        {ids.map((id, index) => {
          const buyer = byId.get(id)!
          const { name, channel, region, date, signal, question } = buyer
          return (
            <li key={index} aria-current={id === activeId || undefined}>
              <div className="bos-shortlist__identity">
                <strong>{index+1}. {name}</strong>
                {buyer.eligibility&&<span className="g-eligibility" data-state={buyer.eligibility}>
                  {buyer.eligibility==='accepted'?(zh?'已審核':'Accepted'):buyer.eligibility==='pending'?(zh?'待審核':'Pending review'):
                    buyer.eligibility==='stale'?(zh?'依據過期':'Stale evidence'):(zh?'暫停起草':'Draft blocked')}
                </span>}
                <span>{[region[lang], channelLabel(channel, playbook, lang)].filter(Boolean).join(' · ')}</span>
              </div>
              <p className="bos-shortlist__signal">
                <time dateTime={date}>{date}</time>{' '}{signal[lang]}
              </p>
              <p className="bos-shortlist__question">
                <CircleHelp aria-hidden size={15} />
                <span>{zh ? '要確認嘅係' : 'To check'} · {question[lang]}</span>
              </p>
              <div className="bos-shortlist__actions">
                <button type="button" onClick={() => onEvidence(id)} aria-label={evidence + ' · ' + name}>
                  <BookOpen aria-hidden size={15} />{evidence}
                </button>
                {alternatives.length > 0 && (
                  <label className="bos-shortlist__swap">
                    <ArrowLeftRight aria-hidden size={15} />
                    <select
                      aria-label={swap + ' · ' + name}
                      value=""
                      onChange={event => onSelect(ids.map(current => current === id ? event.target.value : current))}
                    >
                      <option value="" disabled>{swap}</option>
                      {alternatives.map(other => <option key={other.id} value={other.id}>{other.name}</option>)}
                    </select>
                  </label>
                )}
                {canWrite&&<button
                  type="button"
                  className="bos-shortlist__draft"
                  data-primary={id === primary}
                  aria-label={draft + (zh ? '俾' : ' to ') + name}
                  onClick={() => onDraft(id)}
                >
                  <Mail aria-hidden size={15} />{draft}
                </button>}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
