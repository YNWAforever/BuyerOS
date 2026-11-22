'use client';
import type {ComponentProps} from 'react';
import {LiveBuyerResults} from './buyer-results';
import {useOutcomeEditor} from './manual-outcome';

export function LiveBuyers(props:Omit<ComponentProps<typeof LiveBuyerResults>,'outcomeEditor'|'showOutcomeAction'>){
  const canRecord=Boolean(props.canEdit||props.canReview);
  const outcomeEditor=useOutcomeEditor(canRecord);
  return <LiveBuyerResults {...props} outcomeEditor={canRecord?outcomeEditor:undefined}/>;
}
