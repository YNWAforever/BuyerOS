import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './ts-loader.mjs';

const {reviewPath, reviewPathFor, reviewOrigin, reviewOriginQuery, reviewReturnPath, reviewPageSize, reviewBuyerId, readReviewKind, reviewKindForQueue} = await loadModule('features/live/review-location.ts');

const scope = {workspace: 'e0000000-0000-4000-8000-000000000001', project: 'e1000000-0000-4000-8000-000000000001'};
const buyer = 'e3200000-0000-4000-8000-000000000001';
const read = path => new URLSearchParams(path.slice(path.indexOf('?') + 1));
const origin = (patch = {}) => ({return_buyer: buyer, return_position: '22', return_review: 'awaiting_review', ...patch});

test('each work queue card names the list it opens', () => {
  assert.equal(reviewKindForQueue('awaiting_review'), 'awaiting_review');
  assert.equal(reviewKindForQueue('unassigned'), 'unassigned');
  assert.equal(reviewKindForQueue('unknown_fit'), 'unknown_fit');
  for (const kind of ['pending_approval', 'failed_job', 'unknown_acceptance', '']) assert.equal(reviewKindForQueue(kind), undefined);
  assert.equal(readReviewKind(new URLSearchParams('review=awaiting_review')), 'awaiting_review');
  assert.equal(readReviewKind(new URLSearchParams('queue=unassigned')), 'unassigned');
  assert.equal(readReviewKind(new URLSearchParams('queue=unknown')), 'unknown_fit');
  for (const search of ['', 'queue=unassigned_unknown', 'review=accepted', 'queue=other']) {
    assert.equal(readReviewKind(new URLSearchParams(search)), undefined, `reject ${JSON.stringify(search)}`);
  }
});

test('the unassigned and unknown fit lists keep their own card filter', () => {
  const unassigned = read(reviewPathFor('unassigned', scope, 12, buyer, 22));
  assert.equal(unassigned.get('queue'), 'unassigned');
  assert.equal(unassigned.has('review'), false);
  assert.equal(unassigned.get('offset'), '12');
  assert.equal(unassigned.get('buyer'), buyer);
  assert.equal(unassigned.get('position'), '22');
  assert.equal(read(reviewPathFor('unknown_fit', scope, 0)).get('queue'), 'unknown');
  assert.equal(read(reviewPath(scope)).get('review'), 'awaiting_review', 'the review card is unchanged');
});

test('only a canonical record id counts as the selected queue buyer', () => {
  assert.equal(reviewBuyerId(buyer), buyer);
  for (const value of [buyer.toUpperCase(), 'not-a-buyer', `${buyer}0`, '', null, undefined]) {
    assert.equal(reviewBuyerId(value), null, `reject ${JSON.stringify(value)}`);
  }
});

test('the review path stays scoped and omits an unset offset and position', () => {
  assert.equal(reviewPageSize, 12);
  const home = reviewPath(scope);
  assert.equal(home, `/app/overview?workspace=${scope.workspace}&project=${scope.project}&review=awaiting_review`);
  const params = read(home);
  for (const key of ['offset', 'buyer', 'position']) assert.equal(params.has(key), false, `no ${key} at the queue root`);
});

test('the review path carries an exact page, buyer and position', () => {
  const params = read(reviewPath(scope, 12, buyer, 22));
  assert.equal(params.get('offset'), '12');
  assert.equal(params.get('buyer'), buyer);
  assert.equal(params.get('position'), '22');
  assert.equal(read(reviewPath(scope, 0, buyer, 0)).has('offset'), false, 'page one has no offset');
  assert.equal(read(reviewPath(scope, 0, buyer, 0)).get('position'), '0', 'position zero is still recorded');
});

test('a malformed buyer or position is never serialized', () => {
  const upper = buyer.toUpperCase();
  assert.equal(read(reviewPath(scope, 12, upper, 22)).has('buyer'), false, 'only lowercase canonical ids');
  assert.equal(read(reviewPath(scope, 12, 'not-a-buyer', 22)).has('buyer'), false);
  for (const position of [-1, 1.5, 1000, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(read(reviewPath(scope, 12, buyer, position)).has('position'), false, `reject position ${position}`);
  }
});

// The Studio and preparation query carries return_* keys. The overview path carries
// buyer/position. Reading one as the other would silently drop the return trip.
const studioSearch = patch => new URLSearchParams({workspace: scope.workspace, project: scope.project, ...patch});

test('return metadata is accepted only for this buyer in this exact scope', () => {
  assert.deepEqual(reviewOrigin(studioSearch(origin()), scope, buyer), origin());
  assert.equal(reviewOrigin(read(reviewPath(scope, 12, buyer, 22)), scope, buyer), undefined, 'an overview path is not return metadata');
  assert.equal(reviewOrigin(studioSearch({}), scope, buyer), undefined, 'no return marker');
  const legacy = new URLSearchParams({workspace: scope.workspace, project: scope.project, return_buyer: buyer, return_position: '22'});
  assert.deepEqual(reviewOrigin(legacy, scope, buyer), origin(),
    'a Studio link saved before the queue kinds still returns to Awaiting review');
  const foreign = {...scope, project: 'e1000000-0000-4000-8000-000000000002'};
  assert.equal(reviewOrigin(new URLSearchParams({workspace: foreign.workspace, project: foreign.project, ...origin()}), scope, buyer), undefined, 'foreign project');
  assert.equal(reviewOrigin(studioSearch(origin()), scope, 'e3200000-0000-4000-8000-000000000002'), undefined, 'other buyer');
  assert.equal(reviewOrigin(studioSearch(origin()), scope, null), undefined, 'no selected buyer');
  for (const position of ['', '-1', '1000', '2a', ' 22']) {
    assert.equal(reviewOrigin(studioSearch(origin({return_position: position})), scope, buyer), undefined, `reject ${JSON.stringify(position)}`);
  }
  for (const review of ['pending_approval', 'unknown', 'UNASSIGNED']) {
    assert.equal(reviewOrigin(studioSearch(origin({return_review: review})), scope, buyer), undefined, `reject ${review}`);
  }
});

test('a handoff from either extra list returns to that same list', () => {
  for (const [kind, key, value] of [['unassigned', 'queue', 'unassigned'], ['unknown_fit', 'queue', 'unknown']]) {
    const handedOff = reviewOriginQuery(kind, buyer, 22);
    assert.deepEqual(handedOff, {return_buyer: buyer, return_position: '22', return_review: kind});
    const returned = reviewOrigin(studioSearch(handedOff), scope, buyer);
    assert.deepEqual(returned, handedOff, 'the query survives the Studio round trip');
    const path = read(reviewReturnPath(scope, returned));
    assert.equal(path.get(key), value, `the return path reopens ${kind}`);
    assert.equal(path.get('review'), null, 'it never falls back to the review card');
    assert.equal(path.get('offset'), '12');
    assert.equal(path.get('buyer'), buyer);
  }
});

test('every return position resolves back to its own page and row', () => {
  const cases = [[0, 0], [5, 0], [11, 0], [12, 12], [22, 12], [23, 12], [999, 996]];
  for (const [position, offset] of cases) {
    const path = reviewReturnPath(scope, origin({return_position: String(position)}));
    const overview = read(path);
    assert.equal(overview.get('offset') ?? '0', String(offset), `page for position ${position}`);
    assert.equal(overview.get('buyer'), buyer, 'the row buyer survives the return path');
    assert.equal(overview.get('position'), String(position), 'the row position survives the return path');
    assert.equal(overview.has('return_position'), false, 'the return path uses overview keys only');
    assert.deepEqual(reviewOrigin(studioSearch(origin({return_position: String(position)})), scope, buyer),
      origin({return_position: String(position)}), 'the preparation query still names the same row');
  }
});
