import type {DataMode} from './mode';
import type {Store,OutreachDraft} from '@/services/contracts';

export const DEMO_KEYS = ['buyeros-demo-v1', 'buyeros-drafts-v1', 'buyeros-prefs-v1'] as const;

interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void; }

/** Live mode must never read or write a demo key. Demo mode is unchanged. */
export function readDemoState(storage: StorageLike, mode: DataMode): Record<string, unknown> {
  if (mode !== 'demo') return {};
  const out: Record<string, unknown> = {};
  for (const key of DEMO_KEYS) {
    const raw = storage.getItem(key);
    if (raw) out[key] = raw;
  }
  return out;
}

export function writePrefs(storage: StorageLike, mode: DataMode, prefs: {locale: string}): void {
  if (mode !== 'demo') return;
  storage.setItem('buyeros-prefs-v1', JSON.stringify({locale: prefs.locale}));
}

type UnknownRecord=Record<string,unknown>;
const isRecord=(value:unknown):value is UnknownRecord=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const isText=(value:unknown):value is string=>typeof value==='string';
const isNumber=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const isTextList=(value:unknown):value is string[]=>Array.isArray(value)&&value.every(isText);
const isBase=(value:unknown):value is UnknownRecord=>isRecord(value)&&isText(value.id)&&isText(value.projectId)&&isText(value.workspaceId)&&value.dataMode==='demo';
const inList=(value:unknown,items:readonly string[])=>typeof value==='string'&&items.includes(value);

function isEvidence(value:unknown):boolean {
  return isBase(value)&&isText(value.title)&&isText(value.type)&&isText(value.excerpt)&&isText(value.language)&&
    isText(value.observedAt)&&isText(value.requirement)&&inList(value.kind,['Observation','Sample inference'])&&typeof value.contradicts==='boolean';
}
function isCompany(value:unknown):boolean {
  return isBase(value)&&isText(value.name)&&isText(value.market)&&isText(value.type)&&
    inList(value.fit,['Match','Needs review','Not a match'])&&isText(value.why)&&
    inList(value.review,['Awaiting review','Accepted','Rejected'])&&
    inList(value.contact,['Not researched','Public address / unverified','Provider-marked valid','Catch-all','Unavailable','Suppressed'])&&
    inList(value.policy,['Allowed','Unknown'])&&typeof value.suppressed==='boolean'&&
    Array.isArray(value.evidence)&&value.evidence.every(isEvidence)&&isText(value.missing)&&isText(value.note)&&
    isText(value.owner)&&isTextList(value.activity);
}
function isList(value:unknown):boolean {
  return isBase(value)&&isText(value.name)&&isTextList(value.members);
}
function isDraft(value:unknown):value is OutreachDraft {
  return isBase(value)&&isText(value.buyerId)&&isText(value.recipient)&&isText(value.subject)&&isText(value.body)&&
    Number.isInteger(value.revision)&&(value.revision as number)>=0&&inList(value.status,['Draft','In review','Approved'])&&
    (value.approvedRevision===undefined||Number.isInteger(value.approvedRevision))&&
    (value.approver===undefined||isText(value.approver))&&(value.approvedAt===undefined||isText(value.approvedAt))&&
    typeof value.policyReviewed==='boolean'&&isText(value.sender)&&value.delivery==='Not connected'&&
    isText(value.followup)&&isText(value.objective)&&isText(value.tone)&&isText(value.language)&&isText(value.valueProposition);
}
function isQuote(value:unknown):boolean {
  return isBase(value)&&isTextList(value.companyIds)&&isNumber(value.cost)&&value.cost>=0&&value.currency==='USD'&&
    isText(value.expiresAt)&&Number.isFinite(Date.parse(value.expiresAt))&&inList(value.status,['Reserved','Confirmed','Cancelled']);
}
function isCost(value:unknown):boolean {
  return isBase(value)&&isText(value.category)&&isNumber(value.amount)&&value.amount>=0&&value.currency==='USD'&&isText(value.eventId);
}
function isOutcome(value:unknown):boolean {
  return isBase(value)&&isText(value.buyerId)&&isText(value.stage)&&isText(value.at)&&Number.isFinite(Date.parse(value.at));
}
function isRun(value:unknown):boolean {
  return isBase(value)&&isText(value.status)&&Number.isInteger(value.stage)&&Number.isInteger(value.count)&&
    Number.isInteger(value.rawCount)&&isText(value.scenario)&&isNumber(value.budget)&&isText(value.startedAt)&&
    Number.isFinite(Date.parse(value.startedAt))&&Number.isInteger(value.profileVersion)&&
    (value.target===undefined||Number.isInteger(value.target));
}

export function parseDemoStore(raw:string,defaults:Store):Store|null {
  try{
    const value:unknown=JSON.parse(raw);
    if(!isRecord(value)||!Array.isArray(value.companies)||value.companies.length!==24||!value.companies.every(isCompany)||
      !Array.isArray(value.lists)||!value.lists.every(isList)||!Array.isArray(value.drafts)||!value.drafts.every(isDraft)||
      !Array.isArray(value.quotes)||!value.quotes.every(isQuote)||!Array.isArray(value.costs)||!value.costs.every(isCost)||
      !Array.isArray(value.outcomes)||!value.outcomes.every(isOutcome)||!Array.isArray(value.runs)||!value.runs.every(isRun)||
      !isNumber(value.budget)||value.budget<0||!isNumber(value.discoveryBudget)||value.discoveryBudget<0||
      !isNumber(value.contactUnitPrice)||value.contactUnitPrice<0||!inList(value.locale,['en','zh-HK'])||!isText(value.defaultMarkets))return null;
    return {...defaults,companies:value.companies as Store['companies'],lists:value.lists as Store['lists'],
      drafts:value.drafts,quotes:value.quotes as Store['quotes'],costs:value.costs as Store['costs'],
      outcomes:value.outcomes as Store['outcomes'],runs:value.runs as Store['runs'],budget:value.budget,
      discoveryBudget:value.discoveryBudget,contactUnitPrice:value.contactUnitPrice,locale:value.locale as Store['locale'],
      defaultMarkets:value.defaultMarkets};
  }catch{return null;}
}

export function parseDemoDrafts(raw:string):OutreachDraft[]|null {
  try{
    const value:unknown=JSON.parse(raw);
    return Array.isArray(value)&&value.every(isDraft)?value.filter(d=>d.recipient.endsWith('.example')):null;
  }catch{return null;}
}

/** Explicit local save: keep workflow values but omit free text and narrative history. */
export function demoSaveSnapshot(store:Store,defaults:Pick<Store,'defaultMarkets'>):Store {
  return {...store,companies:store.companies.map(c=>({...c,note:'',owner:'Willy Lai',activity:[]})),
    drafts:[],lists:store.lists.map((l,i)=>({...l,name:'Saved demo list '+(i+1)})),defaultMarkets:defaults.defaultMarkets};
}
