import type { Brand, Brief, Buyer, Draft, Lang, Playbook } from './model'
import { brandSignature, primaryProduct } from './model'
import { isRelationshipPlaybook, playbookBase } from './playbook-pack'

type Kind = 'intro' | 'objection' | 'followup'
type Edit = { field: 'subject' | 'body'; before: string; after: string }

function productFor(brand: Brand, brief: Brief) {
  return brief.product.trim() || primaryProduct(brand.product)
}

export function draftReviewHash(draft: Draft, brand: Brand, buyer: Buyer): string {
  const value = JSON.stringify([
    draft.brandId, draft.brandName, brand.name, draft.buyerId, buyer.name,
    draft.kind ?? 'intro', draft.brief.product, draft.brief.language, Boolean(draft.brief.concise),
    draft.subject, draft.body,
  ])
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x85ebca6b)
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0')
}

export function draftConfirmed(draft: Draft, brand: Brand, buyer: Buyer): boolean {
  return draft.confirmedHash === draftReviewHash(draft, brand, buyer)
}

// Keep the template's inputs deliberately narrow. Internal evidence stays in the buyer view.
function template(name: string, company: string, product: string, lang: Lang, kind: Kind,
                  concise=false, base: Playbook='wholesale') {
  if (isRelationshipPlaybook(base)) {
    const item = product || (lang === 'zh' ? '呢項安排' : 'this offering')
    if (lang === 'zh') {
      if (kind === 'followup') return {
        subject: `跟進${item}嘅安排`,
        lines: [`${company} 團隊，你哋好！`, `想跟進一下${item}嘅安排。`,
          concise ? '請問幾時方便再傾？' : '請問幾時方便再傾？需要我準備其他資料嗎？', '唔該晒！', name],
      }
      if (kind === 'objection') return {
        subject: `了解你哋對${item}嘅考慮`,
        lines: [`${company} 團隊，你哋好！`, `多謝你哋提出對${item}嘅考慮。`,
          concise ? '邊方面最需要先釐清？' : '邊方面最需要先釐清？有咩資料可以幫你哋評估？', '唔該晒！', name],
      }
      return {
        subject: `想了解 ${company} 對${item}嘅安排`,
        lines: [`${company} 團隊，你哋好！`, `想同你哋了解${item}可以點樣幫到手。`,
          concise ? '請問邊位同事負責相關安排？' : '請問邊位同事負責相關安排？方便安排一次簡短交流嗎？', '唔該晒！', name],
      }
    }
    if (kind === 'followup') return {
      subject: `Following up on ${item} for ${company}`,
      lines: [`Hello ${company} team,`, `I’m following up about ${item}.`,
        concise ? 'Is now a good time to continue the conversation?' : 'Would a short catch-up be useful, or would another time be better?',
        'Best regards,', name],
    }
    if (kind === 'objection') return {
      subject: `Clarifying your priorities for ${item}`,
      lines: [`Hello ${company} team,`, `Thank you for raising your concern about ${item}.`,
        concise ? 'Which part would be most useful to clarify first?' : 'Which part would be most useful to clarify first, and what would help you assess it?',
        'Best regards,', name],
    }
    return {
      subject: `Exploring ${item} with ${company}`,
      lines: [`Hello ${company} team,`, `I’m reaching out about ${item} and would value your team’s perspective.`,
        concise ? 'Could you connect me with the right person to discuss this?' : 'Could you point me to the person who shapes priorities here? Would a short conversation be useful?',
        'Best regards,', name],
    }
  }
  const objection = kind === 'objection'
  if(kind==='followup'){
    const item=product||(lang==='zh'?'呢類產品':'this product category')
    return lang==='zh'?{
      subject:'跟進 '+item+' 嘅採購安排',
      lines:[company+' 團隊，你哋好！','想跟進一下'+item+'嘅採購安排。',concise?'方便再傾嗎？':'請問幾時方便再傾？需要我提供其他資料嗎？','唔該晒！',name],
    }:{
      subject:'Following up on '+item+' for '+company,
      lines:['Hello '+company+' team,','I’m following up about '+item+'.',concise?'Is this a good time to talk?':'Would a short overview help, or would another time be better?','Best regards,',name],
    }
  }
  if (lang === 'zh') {
    const item = product || '呢類產品'
    return {
      subject: objection ? `關於${item}嘅價格` : `想了解 ${company} 對${item}嘅需求`,
      lines: [
        `${company} 團隊，你哋好！`,
        objection ? `明白你哋揀${item}嘅時候，價錢係一個重要考慮。` : `想同你哋介紹一下${item}。`,
        objection
          ? '想問下你哋比較緊邊種包裝同規格？咁我哋就可以按返同一個標準比較。'
          : concise?'請問邊位同事負責採購？':'請問邊位同事負責採購呢類產品？一份簡短嘅產品介紹對你哋有冇幫助？',
        '唔該晒！',
        name,
      ],
    }
  }
  const item = product || 'this product category'
  return {
    subject: objection ? `Comparing prices for ${item}` : `A question about ${item} for ${company}`,
    lines: [
      `Hello ${company} team,`,
      objection ? `I understand that price matters when choosing ${item}.` : `I’m writing to ask about ${item}.`,
      objection
        ? 'Which pack size and specifications are you comparing? That would help us compare like for like.'
        : concise?'Who handles purchasing on your team?':'Who handles purchasing for this category on your team? Would a short product overview be useful?',
      'Best regards,',
      name,
    ],
  }
}

export function verifiedTemplate(draft:Draft,buyer:Buyer,approved?:Brand):boolean{
  if(!approved||draft.needsReview||draft.brandId!==approved.id||draft.brandName!==approved.name||
    draft.buyerId!==buyer.id||draft.brief.product!==approved.product)return false
  const {subject,lines}=template(brandSignature(approved),buyer.name,approved.product,draft.brief.language,
    draft.kind??'intro',draft.brief.concise,playbookBase(approved))
  const [greeting,opening,question,closing,signature]=lines
  return draft.subject===subject&&draft.body===[greeting,opening,question,[closing,signature].filter(Boolean).join('\n')].join('\n\n')
}

export function newDraft(brand: Brand, buyer: Buyer, brief: Brief, kind: Kind = 'intro'): Draft {
  const product = productFor(brand, brief)
  const { subject, lines } = template(brandSignature(brand), buyer.name, product, brief.language,
    kind, brief.concise, playbookBase(brand))
  const [greeting, opening, question, closing, signature] = lines
  return {
    kind, id: crypto.randomUUID(), date: new Date().toISOString(), version: 0,
    brandId: brand.id, brandName: brand.name, buyerId: buyer.id, brief: { ...brief, product },
    subject, body: [greeting, opening, question, [closing, signature].filter(Boolean).join('\n')].join('\n\n'),
  }
}

export function needsReview(draft: Draft, brand: Brand, brief: Brief): boolean {
  return draft.brandId !== brand.id || draft.brandName !== brand.name ||
    draft.brief.product !== productFor(brand, brief) || draft.brief.language !== brief.language ||
    Boolean(draft.brief.concise) !== Boolean(brief.concise)
}

export function editedFollowup(draft?:Draft) {
  if (!draft?.generated || draft.kind !== 'followup' || draft.version !== 0 || 'threadId' in draft) return false
  if (draft.body !== draft.generated.body || draft.subject !== draft.generated.subject) return true
  // A linked edit may need translation again if its previous wording fails a meaning check.
  const base = draft.translationOf && draft.translationBase
  return !!base && (draft.body !== base.body || draft.subject !== base.subject)
}

export function reviewDraft(draft: Draft, buyer: Buyer, brand: Brand, brief: Brief,
                            recommendation?:Draft['generated'], translationSource?:Draft) {
  const product = productFor(brand, brief)
  // The verified source is the pre-request snapshot, never a later manual edit.
  const source = recommendation && translationSource && translationSource.id===draft.id &&
    translationSource.buyerId===buyer.id && draft.buyerId===buyer.id &&
    translationSource.brandId===brand.id && draft.brandId===brand.id &&
    translationSource.kind==='followup' && draft.kind==='followup' &&
    translationSource.brief.language===draft.brief.language && brief.language!==draft.brief.language &&
    translationSource.brief.product===product && translationSource.brief.concise===brief.concise
    ? translationSource : undefined
  const baseline=source??draft.generated
  const changes: Edit[] = []
  // Patch exact source lines only. Never guess the intent of a manual rewrite.
  const replacements = { subject: new Map<string, string>(), body: new Map<string, string>() }
  const base = playbookBase(brand)
  for (const kind of ['intro', 'objection','followup'] as const) {
    const old = template(draft.brandName, buyer.name, draft.brief.product, draft.brief.language, kind,
      draft.brief.concise, base)
    const next = template(brandSignature(brand), buyer.name, product, brief.language, kind,
      brief.concise, base)
    replacements.subject.set(old.subject, next.subject)
    old.lines.forEach((line, index) => {
      if (line) replacements.body.set(line, next.lines[index])
    })
  }
  if(baseline){
    const next=template(brandSignature(brand),buyer.name,product,brief.language,draft.kind??'intro',
      brief.concise,base)
    const [greeting,opening,question,closing,signature]=next.lines
    replacements.subject.set(baseline.subject,recommendation?.subject??next.subject)
    if(!recommendation&&brief.language===draft.brief.language&&brief.concise===draft.brief.concise){
      for(const line of baseline.body.split('\n')){
        if(line)replacements.body.set(line,line===draft.brandName?brandSignature(brand):
          draft.brief.product?line.replaceAll(draft.brief.product,product):line)
      }
    }else{
      // The signature is always the final block, even when the detail paragraph is optional.
      const before=baseline.body.split('\n\n')
      const after=recommendation?.body.split('\n\n')??
        [greeting,opening,question,[closing,signature].filter(Boolean).join('\n')]
      before.forEach((block,i)=>{
        const value=i===before.length-1?after.at(-1)??'':
          i===before.length-2?after.slice(i,-1).join('\n\n'):i<after.length-1?after[i]:''
        block.split('\n').forEach((line,j)=>{
          if(line)replacements.body.set(line,block.includes('\n')?value.split('\n')[j]??'':value)
        })
      })
    }
  }
  function patch(field: Edit['field'], before: string) {
    const after = replacements[field].get(before) ?? before
    if (before !== after) changes.push({ field, before, after })
    return after
  }
  const proposed: Draft = {
    ...draft, generated:recommendation, translationOf:source?.id, translationBase:undefined,
    confirmedHash: undefined,
    brandName: brand.name, brief: { ...brief, product },
    subject: patch('subject', draft.subject),
    body: draft.body.split('\n\n').flatMap(block => {
      const updated = block.split('\n').map(line => patch('body', line)).join('\n')
      // Remove the separator only for a removed generated paragraph. Keep manual spacing.
      return block && !updated ? [] : [updated]
    }).join('\n\n'),
  }

  // Ignore names and current values that legitimately contain the old wording.
  function prose(text: string, old = '') {
    for (const value of [buyer.name, brand.name, product].sort((a, b) => b.length - a.length)) {
      if (value && value.toLowerCase().includes(old.toLowerCase())) text = text.replaceAll(value, ' ')
    }
    return text
  }
  const body = prose(proposed.body)
  function stale(old: string, current: string) {
    if (!old || old === current) return false
    const text = prose(proposed.subject + '\n' + proposed.body, old)
    const literal = old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = /^[a-z0-9]/i.test(old) && /[a-z0-9]$/i.test(old) ? `\\b${literal}\\b` : literal
    return new RegExp(pattern, 'i').test(text)
  }
  // Do not silently leave private additions in the old language, or drop
  // an extra paragraph from the review while changing the other lines.
  const untranslated = draft.kind==='followup' && draft.brief.language!==brief.language && !!draft.generated &&
    (!source && (!!draft.translationBase || !!draft.translationOf ||
      draft.subject!==draft.generated.subject || draft.body!==draft.generated.body) ||
     !!source && (draft.subject!==source.subject || draft.body!==source.body ||
       proposed.subject!==recommendation?.subject || proposed.body!==recommendation?.body ||
       source.body.split('\n\n').length!==recommendation?.body.split('\n\n').length))
  const unresolved = untranslated || stale(draft.brandName, brand.name) || stale(draft.brief.product, product) ||
    (draft.brief.language !== brief.language && !(brief.language === 'zh' ? /\p{Script=Han}/u : /[a-z]{2}/i).test(body))
  return { proposed, changes, unresolved, untranslated }
}
