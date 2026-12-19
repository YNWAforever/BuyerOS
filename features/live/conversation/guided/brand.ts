import type { Lang, Memory } from './model'
import { classifyPreference, preferenceChannel, preferenceText, requestedPreference } from './preferences'

export { preferenceChannel }

const temporary = /今次|呢次|暫時|只限|\b(?:this (?:time|chat|once|one|email|draft)|for now|just once)\b/i
const withdrawn = /唔好記|唔使記|忘記|不要記|唔好儲存|\b(?:forget|(?:don['’]t|do not|never) (?:remember|save|store))\b/i

// Only copy wording made up of preference terms. Never keep an arbitrary
// remainder of a "remember" request (e.g. a buyer name or commercial claim).
const topic = /短|簡|長|語氣|風格|直接|親切|自然|專業|正式|清晰|友善|輕鬆|精煉|廣東話|英文|中文|重點|條列|表格|進口|tone|style|short|brief|concise|friendly|direct|warm|professional|casual|formal|simple|polite|english|cantonese|chinese|bullet|table|import/i
const words = /\b(?:i|we|my|our|prefer|like|a|an|the|to|in|of|and|for|with|use|keep|make|write|be|more|less|very|it|them|are|is|first|always|please|short(?:er)?|brief|concise|friendly|direct|warm|professional|casual|formal|informal|simple|polite|clear|tone|style|preferred|english|cantonese|chinese|e-?mails?|outreach|introductory|drafts?|messages?|replies|answers?|sentences?|paragraphs?|bullet(?:s| points)?|tables?|prioriti[sz]e|prefer|buyers?|who|import(?:ers?)?|directly)\b/gi
const phrases = /我哋|我|鍾意|喜歡|偏好|比較|希望|想|用|寫|覆|嘅|啲|一點|少少|同埋|同|要|都|保持|更加|較|多|少|短|簡短|簡潔|簡單|精簡|精煉|清晰|直接|親切|自然|專業|正式|友善|輕鬆|禮貌|有|唔好太?硬銷|廣東話|英文|中文|語氣|風格|文風|電郵|開發信|郵件|信|回覆|句子|重點|列點|條列|表格|優先|揀|搵|睇|買家|進口商|進口/g

// A bare "this time only" qualifies the whole request. Split only when the
// one-off clause has its own instruction and the other has a durable cue.
function enduringClause(input: string) {
  if (!temporary.test(input)) return requestedPreference(input)
  const sentence = input.replace(/[。.!！]+$/, '')
  const boundary = /(?:[,，;；。.!！]\s*)?(?:但係?|不過|\b(?:but|and)\b)\s*|[,，;；。.!！]\s*/gi
  for (const match of sentence.matchAll(boundary)) {
    const left = sentence.slice(0, match.index).trim()
    const right = sentence.slice(match.index + match[0].length).trim()
    const [once, lasting] = temporary.test(left) ? [left, right] : [right, left]
    const action = once.replace(temporary, '').replace(/^[,，\s]+/, '')
    if (temporary.test(lasting) || action.search(boundary) !== -1) continue
    if (topic.test(action) || preferenceChannel(action)) return requestedPreference(lasting)
  }
}

export function detectMemory(text: string, lang: Lang): Omit<Memory, 'id' | 'date'> | undefined {
  const raw = text.trim()
  if (!raw || raw.length > 200 || withdrawn.test(raw)) return
  const clause = enduringClause(raw)
  if (!clause) return
  const { value, detail } = clause
  const typed = classifyPreference(value)
  if (typed?.key === 'channel') return { channel: typed.value, text: preferenceText[typed.value][lang] }
  if (typed) return { text: value }
  if (!topic.test(detail) || detail.replace(words, '').replace(phrases, '').replace(/[\s,.，。!！、]/g, '')) return
  return { text: value }
}
