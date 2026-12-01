import fs from 'node:fs';
import vm from 'node:vm';
import * as acorn from 'acorn';

const HTML = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
let pass = 0, fail = 0;

function ok(cond, msg) {
  if (cond) { pass++; console.log(`  PASS  ${msg}`); }
  else { fail++; console.log(`  FAIL  ${msg}`); }
}
function eq(actual, expected, msg) {
  ok(actual === expected, msg + `  [got ${actual}]`);
}
function has(needle, msg) {
  ok(HTML.includes(needle), msg);
}
function scriptWith(needle) {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) {
    if (m[1].includes(needle)) return m[1];
  }
  return '';
}
function functionSource(code, name) {
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
  const node = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id && n.id.name === name);
  return node ? code.slice(node.start, node.end) : '';
}
function functionNames(code) {
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
  return new Set(ast.body.filter(n => n.type === 'FunctionDeclaration' && n.id).map(n => n.id.name));
}

const code = scriptWith('function getPlayOrder(');
const names = functionNames(code);
const helpers = [
  'ordinalLabel', 'resetGridEditState', 'getPlayOrder', 'getNextOpenHole',
  'getHoleStatus', 'canJumpToHole', 'snapshotHoleScores', 'restoreHoleScores',
  'jumpToHole', 'stepGridHole', 'startGridEdit', 'cancelGridEdit', 'saveGridEdit'
];
const harnessCode = helpers.map(name => functionSource(code, name)).join('\n');

function makeHarness({ currentHole = 1, finished = [], holeSequence = [] } = {}) {
  const scores = Array.from({ length: 18 }, () => ({}));
  const sandbox = {
    currentHole,
    holeSequence: holeSequence.slice(),
    finishedHoles: new Set(finished),
    editingHole: false,
    editOriginHole: null,
    editDraftScores: null,
    players: [{ name: 'A', scores }],
    precomputeAllTotals() {},
    updateHole() {},
    updateCourseInfoBar() {}
  };
  vm.createContext(sandbox);
  vm.runInContext(harnessCode + '\nthis.__api={' + helpers.join(',') + '};', sandbox);
  return sandbox;
}

console.log('\n[1] Variant B grid is wired behind a reversible flag');
{
  has('const USE_HOLE_GRID_NAV =', 'grid navigation has a feature flag');
  has("get('oldNav') === '1'", '?oldNav=1 keeps the legacy navigation');
  has("localStorage.getItem('bbb_old_nav') === '1'", 'localStorage override keeps the legacy navigation');
  has('id="legacyNavButtons"', 'legacy navigation is preserved for rollback');
  has('id="holeGridWrap"', 'grid container exists');
  has('id="holeGridRows"', 'grid rows container exists');
  has('id="gridPrevHole"', 'grid Prev button exists');
  has('id="gridNextHole"', 'grid Next button exists');
  has('id="gridEditHole"', 'grid Edit button exists');
  has('id="gridFinishHole"', 'grid Finish button exists');
  has('id="gridSaveEdit"', 'grid Save button exists');
  has('id="gridCancelEdit"', 'grid Cancel button exists');
  has("legacyNav.classList.toggle('hidden', USE_HOLE_GRID_NAV)", 'legacy nav hides when the grid is on');
  has("gridWrap.classList.toggle('hidden', !USE_HOLE_GRID_NAV)", 'grid hides when the legacy nav is on');
  has('data-jump-hole="', 'finished holes are clickable jump targets');
  has('aria-label="Hole ', 'grid cells carry accessible labels');
  has("gridFinish.onclick = finishCurrentHole", 'grid Finish reuses the capture path');
  ok((HTML.match(/if \(USE_HOLE_GRID_NAV\) return;/g) || []).length >= 3, 'legacy Prev/Next/Edit handlers are disabled in grid mode');
  helpers.forEach(name => ok(names.has(name), `helper ${name}() exists`));
  has('const gridReturnHole = editingHole ? editOriginHole : null;', 'finish remembers the edit origin');
  has('currentHole = gridReturnHole;', 'finish returns to the edit origin after capture');
  has('editingHole,', 'local save carries the edit flag');
  has('editOriginHole,', 'local save carries the edit origin');
  has('editDraftScores,', 'local save carries the edit draft');
  has('editingHole = !!round.editingHole', 'resume restores the edit flag');
  has('resetGridEditState();', 'reset and new round clear the edit state');
}

console.log('\n[2] play order follows the starting nine');
{
  const h1 = makeHarness({ currentHole: 1 });
  const h10 = makeHarness({ currentHole: 10 });
  eq(h1.__api.getPlayOrder().join(','), '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18', 'start at 1 plays the front nine first');
  eq(h10.__api.getPlayOrder().join(','), '10,11,12,13,14,15,16,17,18,1,2,3,4,5,6,7,8,9', 'start at 10 plays the back nine first');
  const hSeq = makeHarness({ currentHole: 4, holeSequence: [10, 11, 12, 13] });
  eq(hSeq.__api.getPlayOrder()[0], 10, 'persisted sequence wins over hole number');
}

console.log('\n[3] only finished holes or the next open hole can be jumped to');
{
  const h = makeHarness({ currentHole: 10, finished: [10], holeSequence: [10] });
  eq(h.__api.getNextOpenHole(), 11, 'next open hole after 10 is 11');
  eq(h.__api.getHoleStatus(10).key, 'current', 'current hole is current');
  eq(h.__api.getHoleStatus(11).key, 'next', 'next open hole is next');
  eq(h.__api.getHoleStatus(12).key, 'open', 'future hole is open');
  eq(h.__api.canJumpToHole(10), false, 'current hole is not a jump target');
  eq(h.__api.canJumpToHole(11), true, 'next open hole is a jump target');
  eq(h.__api.canJumpToHole(12), false, 'future hole is not a jump target');
  h.__api.jumpToHole(12);
  eq(h.currentHole, 10, 'future jump is rejected');
  h.__api.jumpToHole(11);
  eq(h.currentHole, 11, 'next open jump is accepted');
  h.finishedHoles.add(11);
  h.__api.jumpToHole(10);
  eq(h.currentHole, 10, 'finished hole jump is accepted');
}

console.log('\n[4] grid stepping follows play order and wraps');
{
  const fresh = makeHarness({ currentHole: 1 });
  fresh.__api.stepGridHole(1);
  eq(fresh.currentHole, 1, 'Next does not skip an unfinished current hole');
  const freshPrev = makeHarness({ currentHole: 1 });
  freshPrev.__api.stepGridHole(-1);
  eq(freshPrev.currentHole, 1, 'Prev does not leave an unfinished current hole');
  const h = makeHarness({ currentHole: 12, finished: [10, 11, 12], holeSequence: [10, 11, 12] });
  h.__api.stepGridHole(1);
  eq(h.currentHole, 13, 'Next from the last finished hole opens the next hole');
  h.finishedHoles.add(13);
  h.__api.stepGridHole(-1);
  eq(h.currentHole, 12, 'Prev from the next open hole returns to the last finished hole');
  const all10 = makeHarness({ currentHole: 9, finished: Array.from({ length: 18 }, (_, i) => i + 1), holeSequence: [10,11,12,13,14,15,16,17,18,1,2,3,4,5,6,7,8,9] });
  all10.__api.stepGridHole(1);
  eq(all10.currentHole, 10, 'Next wraps from the last played hole to the first played hole');
  const all1 = makeHarness({ currentHole: 18, finished: Array.from({ length: 18 }, (_, i) => i + 1), holeSequence: [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18] });
  all1.__api.stepGridHole(1);
  eq(all1.currentHole, 1, 'Next wraps from hole 18 to hole 1');
}

console.log('\n[5] edit saves a draft, blocks jumps, and Cancel restores the hole');
{
  const h = makeHarness({ currentHole: 12, finished: [10, 11, 12], holeSequence: [10, 11, 12] });
  h.players[0].scores[11] = { firstOn: true, putt: true };
  h.__api.startGridEdit();
  eq(h.editingHole, true, 'edit mode opens');
  eq(h.editOriginHole, 12, 'edit origin is the current hole');
  eq(h.finishedHoles.has(12), false, 'editing removes the hole from finished');
  eq(h.__api.canJumpToHole(11), false, 'jumps are blocked while editing');
  eq(h.__api.getHoleStatus(12).key, 'editing', 'edited hole is marked editing');
  h.players[0].scores[11] = { closest: true };
  h.__api.cancelGridEdit();
  eq(h.editingHole, false, 'cancel leaves edit mode');
  eq(h.finishedHoles.has(12), true, 'cancel restores the finished hole');
  eq(h.currentHole, 12, 'cancel returns to the edited hole');
  eq(h.players[0].scores[11].firstOn, true, 'cancel restores firstOn');
  eq(h.players[0].scores[11].putt, true, 'cancel restores putt');
  eq(h.players[0].scores[11].closest, undefined, 'cancel discards the draft change');
  const h2 = makeHarness({ currentHole: 12, finished: [10, 11], holeSequence: [10, 11] });
  h2.__api.startGridEdit();
  eq(h2.editingHole, false, 'edit is rejected on an unfinished hole');
}

console.log(`\n================  ${pass} passed, ${fail} failed  ================`);
process.exit(fail ? 1 : 0);
