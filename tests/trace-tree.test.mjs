import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTraceTree } from '../web/src/core/trace-tree.mjs';

function span(id, parentId, startMs, durationMs, overrides = {}) {
  return { id, parentId, name: `step ${id}`, kind: 'tool', startMs, durationMs, status: 'ok', ...overrides };
}

function collectIds(roots) {
  const ids = [];
  const visit = (node) => {
    ids.push(node.id);
    for (const child of node.children) visit(child);
  };
  for (const root of roots) visit(root);
  return ids;
}

test('[AC-004.1] 合法父子关系构建嵌套调用树与 roots', () => {
  const spans = [
    span('root', null, 0, 1000),
    span('child', 'root', 100, 400),
    span('grandchild', 'child', 150, 100),
    span('child2', 'root', 600, 200)
  ];
  const tree = buildTraceTree(spans);
  assert.equal(tree.roots.length, 1);
  const root = tree.roots[0];
  assert.equal(root.id, 'root');
  assert.equal(root.span.name, 'step root');
  assert.deepEqual(root.children.map((c) => c.id), ['child', 'child2']);
  assert.equal(root.children[0].children[0].id, 'grandchild');
  assert.equal(root.children[0].children[0].depth, 2);
  assert.equal(tree.missingParents.length, 0);
  assert.equal(tree.cycles.length, 0);
});

test('[AC-004.2] 时间重叠的兄弟 Span 归入并行泳道并排序', () => {
  const spans = [
    span('root', null, 0, 5000),
    span('par_b', 'root', 1000, 2000),
    span('par_a', 'root', 1000, 3000),
    span('par_c', 'root', 1200, 1500)
  ];
  const tree = buildTraceTree(spans);
  const parallelLanes = tree.lanes.filter((lane) => lane.parentId === 'root' && lane.parallel);
  assert.ok(parallelLanes.length >= 2, '重叠兄弟应分布在多条并行泳道');
  const allSpanIds = parallelLanes.flatMap((lane) => lane.spanIds);
  assert.deepEqual([...allSpanIds].sort(), ['par_a', 'par_b', 'par_c']);
  for (const lane of parallelLanes) {
    assert.equal(lane.parallel, true);
    assert.equal(typeof lane.laneId, 'string');
    assert.ok(lane.spanIds.length >= 1);
    const starts = lane.spanIds.map((id) => spans.find((s) => s.id === id).startMs);
    assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
  }

  const sequential = buildTraceTree([
    span('seq_root', null, 0, 5000),
    span('seq_1', 'seq_root', 100, 200),
    span('seq_2', 'seq_root', 400, 200)
  ]);
  const seqLanes = sequential.lanes.filter((lane) => lane.parentId === 'seq_root');
  assert.equal(seqLanes.length, 1);
  assert.equal(seqLanes[0].parallel, false);
  assert.deepEqual(seqLanes[0].spanIds, ['seq_1', 'seq_2']);
});

test('[AC-004.3] 父节点缺失生成显式断链缺口节点，不伪造父 Span', () => {
  const spans = [
    span('root', null, 0, 1000),
    span('orphan', 'missing_parent_7', 200, 300),
    span('orphan_child', 'orphan', 250, 100)
  ];
  const tree = buildTraceTree(spans);
  assert.equal(tree.missingParents.length, 1);
  const record = tree.missingParents[0];
  assert.equal(record.missingParentId, 'missing_parent_7');
  assert.deepEqual(record.spanIds, ['orphan']);
  assert.ok(record.reason.includes('missing_parent_7'));

  const gapNode = tree.roots.find((node) => node.isGap);
  assert.ok(gapNode, '应存在断链缺口占位节点');
  assert.equal(gapNode.kind, 'gap');
  assert.equal(gapNode.span, null, '断链缺口不得伪造父 Span');
  assert.ok(gapNode.reason.includes('missing_parent_7'));
  assert.equal(gapNode.children[0].id, 'orphan');
  assert.equal(gapNode.children[0].children[0].id, 'orphan_child');
  assert.equal(collectIds(tree.roots).length, 2 + 1 + 1);
});

test('[AC-004.4] 自引用与父子成环安全中断且不丢 Span', () => {
  const spans = [
    span('a', 'b', 0, 100),
    span('b', 'a', 50, 100),
    span('self', 'self', 10, 20),
    span('normal', null, 5, 30),
    span('child_of_cycle', 'a', 200, 30)
  ];
  const tree = buildTraceTree(spans);
  assert.equal(tree.cycles.length, 2);
  const cycleKeys = tree.cycles.map((cycle) => cycle.spanIds.join(',')).sort();
  assert.deepEqual(cycleKeys, ['a,b', 'self']);
  for (const cycle of tree.cycles) {
    assert.equal(typeof cycle.reason, 'string');
    assert.ok(cycle.reason.includes('CYCLE_REFERENCE'));
  }
  const ids = collectIds(tree.roots);
  assert.equal(ids.length, spans.length);
  assert.deepEqual([...ids].sort(), ['a', 'b', 'child_of_cycle', 'normal', 'self']);
});

test('[AC-004.1] 空输入与缺失字段输入不抛错', () => {
  const empty = buildTraceTree([]);
  assert.deepEqual(empty, { roots: [], lanes: [], missingParents: [], cycles: [] });
  const weird = buildTraceTree([{ id: 'x' }, null, undefined]);
  assert.equal(weird.roots.length, 1);
  assert.equal(weird.roots[0].id, 'x');
});
