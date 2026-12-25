import type {OutreachDraft} from '@/services/contracts';

/** Pre-approval checklist changes keep status and revision; edits to an approved draft invalidate it. */
export function applyDemoDraftEdit(draft:OutreachDraft,patch:Partial<OutreachDraft>):OutreachDraft{
  const keys=Object.keys(patch);
  if(keys.length===1&&keys[0]==='policyReviewed'&&(patch.policyReviewed||draft.status!=='Approved'))return {...draft,...patch};
  return {...draft,...patch,revision:draft.revision+1,status:'Draft',approvedRevision:undefined,approvedAt:undefined,approver:undefined};
}
