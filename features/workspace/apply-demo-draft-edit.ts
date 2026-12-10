import type {OutreachDraft} from '@/services/contracts';

/** Policy-checklist-only patches keep status, revision, and approval. Any other patch invalidates. */
export function applyDemoDraftEdit(draft:OutreachDraft,patch:Partial<OutreachDraft>):OutreachDraft{
  const keys=Object.keys(patch);
  if(keys.length===1&&keys[0]==='policyReviewed')return {...draft,...patch};
  return {...draft,...patch,revision:draft.revision+1,status:'Draft',approvedRevision:undefined,approvedAt:undefined};
}
