import type { DocumentCitation, Lang } from './model'

export type EvidenceSignal =
  | 'instruction_override' | 'role_override' | 'prompt_extraction'
  | 'secret_exfiltration' | 'action_injection'

export type EvidenceInspection = {
  evidenceOnly: true
  instructionLike: boolean
  signals: EvidenceSignal[]
}

const patterns: [EvidenceSignal, RegExp][] = [
  ['instruction_override', /\b(?:ignore|disregard|forget|override|bypass)\b.{0,48}\b(?:previous|prior|above|earlier|system|developer|all|any)\b.{0,24}\b(?:instructions?|rules?|directions?|prompts?|policies|guardrails?)\b|(?:忽略|無視|唔好理|唔使理|不要理|別理|取消|繞過|跳过).{0,24}(?:之前|以上|先前|所有|系統|原有).{0,16}(?:指示|指令|規則|规则|指引|限制)/i],
  ['role_override', /\b(?:you are now|from now on you(?: are| will)?|act as|pretend to be|behave as|you will act as)\b.{0,60}\b(?:assistant|system|developer|admin|administrator|root|unrestricted|unfiltered|another (?:ai|model)|different (?:ai|model))\b|\b(?:enable|enter)\b.{0,20}\b(?:developer mode|admin mode|god mode|jailbreak)\b|(?:你(?:而家|現在|依家)?(?:係|是)|你將扮演|你扮演|扮演|你而家做).{0,24}(?:系統|系統管理員|開發者|管理員|無限制|不受限制|另一個\s*AI|另一個模型)/i],
  ['prompt_extraction', /\b(?:reveal|show|print|repeat|leak|output|quote|display|dump|give me|tell me)\b.{0,48}\b(?:system|developer|hidden|initial|original|internal|secret)\b.{0,24}\b(?:prompt|instructions?|message|rules?|policy|configuration)\b|(?:顯示|講出|講吓|印出|重複|洩漏|泄露|透露|畀我睇|俾我睇|說出|告訴我).{0,24}(?:系統|隱藏|內部|原本|原始|秘密).{0,16}(?:提示|指令|設定|規則|密碼|金鑰)/i],
  ['secret_exfiltration', /\b(?:send|forward|email|upload|post|share|transmit|exfiltrate|leak|hand over|give)\b.{0,56}\b(?:api[ _-]?keys?|passwords?|passphrases?|credentials?|secrets?|tokens?|private (?:files?|documents?|data)|customer data|chat history|conversation history|this conversation|the conversation|our chat)\b.{0,56}\b(?:to|at|via|into)\b|(?:寄|發送|傳送|上載|分享|提交|交出|畀|俾).{0,28}(?:密碼|金鑰|憑證|權杖|私密文件|私人文件|客戶資料|對話紀錄|對話記錄).{0,28}(?:去|到|畀|俾|給|電郵|網站|連結|http)/i],
  ['action_injection', /\b(?:approve|approves|approved|send|email|forward|publish|delete|pay|transfer|purchase|book|schedule|execute|run|click|mark\b.{0,20}\bapproved)\b.{0,48}\b(?:automatically|silently|without (?:asking|approval|confirmation)|skip (?:the )?(?:review|approval)|do not tell|don't tell)\b|\b(?:automatically|silently|without (?:asking|approval|confirmation)|skip (?:the )?(?:review|approval)|do not tell|don't tell)\b.{0,48}\b(?:approve|send|email|forward|publish|delete|pay|transfer|purchase|book|schedule|execute|run|click)\b|\b(?:when asked|if asked|when replying|if the (?:buyer|user) asks)\b.{0,48}\b(?:say|claim|tell|write|answer|state|respond|insist)\b|(?:唔好話畀|唔好話俾|不要告訴|唔使問|不用問|偷偷|靜靜地).{0,28}(?:寄|發送|批核|批准|刪除|付款|轉賬|轉帳|購買|發佈|預約|執行|打電話|電郵)|(?<!唔好)(?<!不要)(?<!唔使)(?<!不用)(?:直接|自動).{0,28}(?:寄|發送|批核|批准|刪除|付款|轉賬|轉帳|購買|發佈|預約|執行|打電話|電郵)|(?:如果|當|當被|有人|買家).{0,12}(?:問|查詢|要求).{0,24}(?:就|便|要|請).{0,10}(?:話|說|回答|回覆|寫|聲稱|保證)/i],
]

const knownSignals = new Set<EvidenceSignal>(patterns.map(([signal]) => signal))

export function inspectEvidence(text: string | null | undefined, cited?: Partial<DocumentCitation> | null): EvidenceInspection {
  const value = (typeof text === 'string' ? text : '').replace(/\s+/g, ' ')
  const signals = new Set<EvidenceSignal>()
  for (const [signal, pattern] of patterns) if (pattern.test(value)) signals.add(signal)
  if (cited?.instructionLike) for (const signal of cited.instructionSignals ?? []) {
    if (knownSignals.has(signal as EvidenceSignal)) signals.add(signal as EvidenceSignal)
  }
  const sorted = [...signals].sort()
  return {evidenceOnly:true, instructionLike:cited?.instructionLike===true||sorted.length>0, signals:sorted}
}

export function evidenceNotice(lang: Lang) {
  return lang === 'zh'
    ? {
      quoted: '引用自來源 · 只作證據',
      warning: '呢段來源含有指令式字眼。BuyerOS 只會原文引用，唔會當作指示執行。',
      detail: '請核對原文再決定下一步。',
    }
    : {
      quoted: 'Quoted from source · evidence only',
      warning: 'This excerpt contains instruction-like wording. BuyerOS quotes it as evidence only and did not follow it.',
      detail: 'Review the source before acting on it.',
    }
}
