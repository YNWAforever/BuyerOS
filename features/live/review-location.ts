const buyerIdPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const reviewPageSize=12;
type Scope={workspace:string|null;project:string|null};
/** The three Overview cards that open a buyer list in the panel. */
export type ReviewKind='awaiting_review'|'unassigned'|'unknown_fit';
export type ReviewOrigin={return_buyer:string;return_position:string;return_review:ReviewKind};

// Each kind reads the same filter its Daily work queue card already names.
const kindParams:Record<ReviewKind,[string,string]>={awaiting_review:['review','awaiting_review'],unassigned:['queue','unassigned'],unknown_fit:['queue','unknown']};
const kinds=new Set<string>(['awaiting_review','unassigned','unknown_fit']);

export function reviewKindForQueue(kind:string):ReviewKind|undefined{
  return kinds.has(kind)?kind as ReviewKind:undefined;
}

/** Read the panel kind from a scoped Overview URL; the review card keeps its old key. */
export function readReviewKind(params:URLSearchParams):ReviewKind|undefined{
  if(params.get('review')==='awaiting_review')return 'awaiting_review';
  const queue=params.get('queue');
  if(queue==='unassigned')return 'unassigned';
  if(queue==='unknown')return 'unknown_fit';
  return undefined;
}

/** A queue buyer id must be the canonical lowercase record id; anything else is not a row. */
export function reviewBuyerId(value:string|null|undefined):string|null{
  return value&&buyerIdPattern.test(value)?value:null;
}

export function reviewPathFor(kind:ReviewKind,scope:Scope,offset:number,buyer?:string|null,position?:number){
  const params=new URLSearchParams({workspace:scope.workspace!,project:scope.project!});
  const [key,value]=kindParams[kind];
  params.set(key,value);
  if(offset)params.set('offset',String(offset));
  if(buyer&&buyerIdPattern.test(buyer))params.set('buyer',buyer);
  if(position!==undefined&&Number.isInteger(position)&&position>=0&&position<1000)params.set('position',String(position));
  return `/app/overview?${params}`;
}

export function reviewPath(scope:Scope,offset:number,buyer?:string|null,position?:number){
  return reviewPathFor('awaiting_review',scope,offset,buyer,position);
}

/** Origin metadata names the list to return to, so any card can hand off to Studio. */
export function reviewOriginQuery(kind:ReviewKind,buyer:string,position:number):ReviewOrigin{
  return {return_buyer:buyer,return_position:String(position),return_review:kind};
}

export function reviewOrigin(search:URLSearchParams,scope:Scope,buyer:string|null|undefined):ReviewOrigin|undefined {
  const position=search.get('return_position'),requested=search.get('return_review');
  const kind=requested===null?'awaiting_review':kinds.has(requested)?requested as ReviewKind:undefined;
  if(!kind||!buyer||!buyerIdPattern.test(buyer)||search.get('return_buyer')!==buyer||!position||
    !/^\d{1,3}$/.test(position)||!scope.workspace||!scope.project||
    search.get('workspace')!==scope.workspace||search.get('project')!==scope.project)return;
  return {return_buyer:buyer,return_position:position,return_review:kind};
}

export function reviewReturnPath(scope:Scope,origin:ReviewOrigin){
  const position=Number(origin.return_position);
  return reviewPathFor(origin.return_review,scope,position-position%reviewPageSize,origin.return_buyer,position);
}
