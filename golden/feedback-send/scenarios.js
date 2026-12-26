// @ts-check
'use strict';
// Golden scenarios of sending feedback (SPEC.md). Rows are data; feedback-send.golden.test.js runs
// them. Every row starts with a review of an uncommitted change to src/price.ts, open in the diff,
// and one draft, "original", on its line 2.
//
// when   steps: [action, argument]; actions of the editor window (golden/harness/editor/host.js), and
//        `pause`   the save that a send starts stops while the round's snapshot is taken
//        `during`  an action while it is stopped (or while a picker is open); `resume` lets it go on
//        `write`   src/price.ts gets this text on disk
//        `block`   a file where the feedback folder should be
// then   rounds  per round file, in order: words it holds and words it lacks
//        threads  the drafts drawn in the diff
//        window, tree  as in the pull request rows
//        reopened  the tree after the window was closed and opened again

const { matches, someItem, mentions, ABSENT } = require('../harness/expect');

/** @typedef {{ id: string, req: string, name: string, given?: { storage?: boolean, settings?: Record<string, any> }, when: Array<[string, any?]>, then: Record<string, any> }} Row */

const FIRST = 'src/price.ts:2', SECOND = 'src/price.ts:1';
/** @type {[string, any?]} */
const SEND = ['palette', 'Send feedback'];
/** Presses "Send feedback" and waits until the save has stopped. @type {Array<[string, any?]>} */
const SEND_PAUSED = [['pause'], ['during', SEND], ['paused']];
/** @type {Array<[string, any?]>} */
const ADD_SECOND = [['openBox', { path: 'src/price.ts', from: 1 }], ['send', { thread: '', text: 'another', title: 'Add feedback' }]];
/** @type {Array<[string, any?]>} */
const REWORD = [['commentAction', { comment: 'original', title: 'Edit feedback draft' }], ['commentAction', { comment: 'original', title: 'Save', text: 'revised' }]];
/** @param {Array<[string, any?]>} steps @returns {Array<[string, any?]>} */
const during = (steps) => steps.map((s) => ['during', s]);
const none = { [FIRST]: ABSENT, [SECOND]: ABSENT, 'Feedback to send': ABSENT };
const ORIGINAL = { has: ['original', 'src/price.ts'], lacks: ['another', 'revised'] };
const handedOver = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => mentions(`-${i + 1}.md`));

/** src/price.ts with a body of ten lines; `last` is on line 11. */
const longPrice = (/** @type {string} */ last) => `export function price(n: number): number {\n${Array.from({ length: 9 }, (_, i) => `  n += ${i};\n`).join('')}  return ${last};\n}\n`;
/** A longer src/price.ts, open in the diff, with a second draft on its lines 1 to 11. @type {Array<[string, any?]>} */
const ADD_RANGE = [['write', longPrice('n')], ['palette', 'Refresh'], ['clickRow', 'price.ts'],
  ['openBox', { path: 'src/price.ts', from: 1, to: 11 }], ['send', { thread: '', text: 'another', title: 'Add feedback' }]];
const RANGE = 'src/price.ts:1-11';

/** @type {Row[]} */
const scenarios = [
  { id: 'SEND-01', req: 'R-SEND-1', name: 'a sent draft is in the round file and no longer waits', when: [SEND],
    then: { rounds: [ORIGINAL], tree: none, reopened: none, window: { clipboard: handedOver(1), messages: someItem(matches(/^info: .*round 1 saved to \.impact-tree\/feedback\/.*-1\.md.*Checkpoint set/)) } } },
  { id: 'SEND-02', req: 'R-SEND-2', name: 'a draft added during the save stays', when: [...SEND_PAUSED, ...during(ADD_SECOND), ['resume']],
    then: { rounds: [ORIGINAL], tree: { [FIRST]: ABSENT, [SECOND]: 'another' }, reopened: { [FIRST]: ABSENT, [SECOND]: 'another' }, window: { clipboard: handedOver(1) } } },
  { id: 'SEND-03', req: 'R-SEND-2', name: 'a draft reworded during the save stays with its new words', when: [...SEND_PAUSED, ...during(REWORD), ['resume']],
    then: { rounds: [ORIGINAL], tree: { [FIRST]: 'revised' }, reopened: { [FIRST]: 'revised' }, window: { clipboard: handedOver(1) } } },
  { id: 'SEND-04', req: 'R-SEND-2', name: 'a draft deleted during the save does not come back', when: [...SEND_PAUSED, ['during', ['commentAction', { comment: 'original', title: 'Delete feedback draft' }]], ['resume']],
    then: { rounds: [ORIGINAL], tree: none, reopened: none } },
  { id: 'SEND-05', req: 'R-SEND-2', name: 'what stayed goes with the next round, alone', when: [...SEND_PAUSED, ...during(REWORD), ['resume'], SEND],
    then: { rounds: [ORIGINAL, { has: ['revised'], lacks: ['original'] }], tree: none, reopened: none, window: { clipboard: handedOver(2) } } },
  { id: 'SEND-06', req: 'R-SEND-3', name: 'a second press during the save sends nothing more', when: [...SEND_PAUSED, ['during', SEND], ['resume']],
    then: { rounds: [ORIGINAL], tree: none, window: { clipboard: handedOver(1), messages: someItem(matches(/already being sent/)) } } },
  { id: 'SEND-07', req: 'R-SEND-4', name: 'closing the agent picker keeps the draft', when: [['palette', 'Send feedback to…']],
    then: { rounds: [], tree: { [FIRST]: 'original' }, reopened: { [FIRST]: 'original' }, window: { clipboard: [] } } },
  { id: 'SEND-08', req: 'R-SEND-1', name: 'a draft reworded while the picker is open is sent as reworded',
    when: [['think'], ['palette', 'Send feedback to…'], ...REWORD, ['answers', ['Copy prompt']]],
    then: { rounds: [{ has: ['revised'], lacks: ['original'] }], tree: none, reopened: none, window: { clipboard: handedOver(1) } } },
  { id: 'SEND-09', req: 'R-SEND-5', name: 'a round that cannot be written keeps the draft and starts no agent', when: [['block'], SEND],
    then: { tree: { [FIRST]: 'original' }, reopened: { [FIRST]: 'original' }, window: { clipboard: [], messages: someItem(matches(/^error: .*not sent.*drafts are kept/)) } } },
  { id: 'SEND-10', req: 'R-SEND-6', name: 'when the editor cannot store what follows, the round is handed over once and the doubt is said', when: [['storage', 'refuses'], SEND],
    then: { rounds: [ORIGINAL], tree: none, window: { clipboard: handedOver(1), messages: someItem(matches(/^warning: .*round 1 saved to .*-1\.md.*drafts.*may come back/)) } } },
  { id: 'SEND-11', req: 'R-SEND-6', name: 'the next change that can be stored puts it right', when: [['storage', 'refuses'], SEND, ['storage', 'works'], ['clickRow', 'Review something else…'], ['clickRow', 'Uncommitted (agent)'], ['clickRow', 'price.ts'], ...ADD_SECOND],
    then: { rounds: [ORIGINAL], reopened: { [FIRST]: ABSENT, [SECOND]: 'another' } } },
  { id: 'SEND-12', req: 'R-SEND-7', name: 'without a storage folder the round is saved with no checkpoint', given: { storage: false }, when: [SEND],
    then: { rounds: [ORIGINAL], tree: none, reopened: none, window: { clipboard: handedOver(1), messages: someItem(matches(/round 1 saved to .*No checkpoint was recorded/)) } } },
  { id: 'SEND-13', req: 'R-SEND-8', name: 'a pull request opened during the save stays on screen', when: [...SEND_PAUSED, ['during', ['answers', ['Preview impact']]], ['during', ['clickRow', 'Review something else…']], ['during', ['clickRow', '#7']], ['during', ['page']], ['resume']],
    then: { rounds: [ORIGINAL], window: { tabs: ['Pull Request #7'], clipboard: handedOver(1), summary: matches(/#7/) } } },
  { id: 'SEND-14', req: 'R-SEND-8', name: 'another local review opened during the save stays on screen', when: [...SEND_PAUSED, ['during', ['clickRow', 'Review something else…']], ['during', ['clickRow', 'Branch + uncommitted']], ['resume']],
    then: { rounds: [ORIGINAL], window: { clipboard: handedOver(1), summary: matches(/^Branch \+ uncommitted/) } } },
  { id: 'SEND-15', req: 'R-SEND-9', name: 'a draft on several lines keeps them in the diff, in the list and after a restart', when: ADD_RANGE,
    then: { tree: { [RANGE]: 'another', [FIRST]: 'original' }, threads: someItem({ lines: '1-11', comments: [{ body: 'another' }] }), reopened: { [RANGE]: 'another' } } },
  { id: 'SEND-16', req: 'R-SEND-9', name: 'the round names all the lines, and a change to the last of them counts', when: [...ADD_RANGE, SEND, ['write', longPrice('n * 2')], ['palette', 'Refresh']],
    then: { rounds: [{ has: [RANGE, 'another'], lacks: [] }], tree: { [`${RANGE} · price`]: matches(/Code changed/), [`${FIRST} · price`]: matches(/No code change/) } } },
];

module.exports = { scenarios };
