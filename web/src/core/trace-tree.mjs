/**
 * 观微（Guanwei）调用树、并行泳道与断链缺口构建（ADR-002）。
 * 纯函数、无副作用：不伪造父节点，不丢 Span，循环引用安全中断。
 */

function compareStr(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function spanIdOf(span, index) {
  const raw = span && typeof span === 'object' ? span.id ?? span.span_id : null;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : `span-${index}`;
}

function parentIdOf(span) {
  const raw = span && typeof span === 'object' ? span.parentId ?? span.parent_span_id ?? span.parent_id ?? null : null;
  return raw === undefined || raw === null || raw === '' ? null : String(raw);
}

function startMsOf(span) {
  if (typeof span.startMs === 'number' && Number.isFinite(span.startMs)) return span.startMs;
  if (typeof span.startedAtMs === 'number' && Number.isFinite(span.startedAtMs)) return span.startedAtMs;
  if (typeof span.started_at === 'string') {
    const parsed = Date.parse(span.started_at);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function durationMsOf(span) {
  const raw = span?.durationMs ?? span?.duration_ms;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : 0;
}

function compareByStart(a, b) {
  const sa = a.startMs === null ? Number.POSITIVE_INFINITY : a.startMs;
  const sb = b.startMs === null ? Number.POSITIVE_INFINITY : b.startMs;
  if (sa !== sb) return sa - sb;
  return compareStr(a.id, b.id);
}

function computeLaneAssignment(siblings) {
  const laneEnds = [];
  const laneNodes = [];
  for (const node of siblings) {
    const start = node.startMs === null ? 0 : node.startMs;
    const end = start + (node.durationMs || 0);
    let placed = false;
    for (let i = 0; i < laneEnds.length; i += 1) {
      if (start >= laneEnds[i]) {
        laneNodes[i].push(node);
        laneEnds[i] = Math.max(laneEnds[i], end);
        node.laneIndex = i;
        placed = true;
        break;
      }
    }
    if (!placed) {
      const idx = laneNodes.length;
      laneNodes.push([node]);
      laneEnds.push(end);
      node.laneIndex = idx;
    }
  }
  return laneNodes;
}

/**
 * 构建调用树。
 * @param {object[]} spans
 * @returns {{ roots: object[], lanes: object[], missingParents: object[], cycles: object[] }}
 */
export function buildTraceTree(spans = []) {
  const list = Array.isArray(spans) ? spans.filter((s) => s && typeof s === 'object') : [];
  const nodeMap = new Map();
  const orderedNodes = [];

  list.forEach((span, index) => {
    const baseId = spanIdOf(span, index);
    const uniqueId = nodeMap.has(baseId) ? `${baseId}#${index}` : baseId;
    const node = {
      id: uniqueId,
      spanId: baseId,
      span,
      parentId: parentIdOf(span),
      children: [],
      depth: 0,
      isGap: false,
      kind: span.kind ?? 'unknown',
      status: span.status ?? 'ok',
      name: span.name ?? span.tool_name ?? baseId,
      startMs: startMsOf(span),
      durationMs: durationMsOf(span),
      laneId: null,
      laneIndex: null,
      reason: null,
      missingParentId: null
    };
    nodeMap.set(uniqueId, node);
    orderedNodes.push(node);
  });

  // 1) 循环引用检测（函数图着色）
  const color = new Map();
  const cycles = [];
  const seenCycles = new Set();
  const inCycle = new Set();

  for (const startId of nodeMap.keys()) {
    if (color.has(startId)) continue;
    const stack = [];
    const localIndex = new Map();
    let cursor = startId;
    while (cursor && nodeMap.has(cursor)) {
      if (color.get(cursor) === 2) break;
      if (localIndex.has(cursor)) {
        const cycleIds = stack.slice(localIndex.get(cursor)).sort(compareStr);
        const key = cycleIds.join('|');
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          cycles.push({
            spanIds: cycleIds,
            cycleLength: cycleIds.length,
            reason: `CYCLE_REFERENCE：父子引用成环（${cycleIds.join(' → ')}），已中断递归`
          });
        }
        for (const id of cycleIds) inCycle.add(id);
        break;
      }
      localIndex.set(cursor, stack.length);
      stack.push(cursor);
      const parentId = nodeMap.get(cursor).parentId;
      cursor = parentId && nodeMap.has(parentId) ? parentId : null;
    }
    for (const id of stack) color.set(id, 2);
  }

  // 2) 父节点缺失 → 断链缺口占位节点（不伪造父节点）
  const gapNodes = new Map();
  const missingParentChildren = new Map();
  const roots = [];

  for (const node of orderedNodes) {
    const parentId = node.parentId;
    if (!parentId) {
      roots.push(node);
      continue;
    }
    if (inCycle.has(node.id)) {
      // 环内节点作为根展示，避免无限递归；所有 Span 均保留
      roots.push(node);
      continue;
    }
    if (!nodeMap.has(parentId) || parentId === node.id) {
      if (parentId === node.id) {
        roots.push(node);
        continue;
      }
      if (!gapNodes.has(parentId)) {
        const gapNode = {
          id: `gap:${parentId}`,
          spanId: null,
          span: null,
          parentId: null,
          children: [],
          depth: 0,
          isGap: true,
          kind: 'gap',
          status: 'warn',
          name: `断链缺口 · 缺失父 Span ${parentId}`,
          startMs: null,
          durationMs: 0,
          laneId: null,
          laneIndex: null,
          reason: `MISSING_PARENT_SPAN：父节点 ${parentId} 不在本次 Trace 中`,
          missingParentId: parentId
        };
        gapNodes.set(parentId, gapNode);
        missingParentChildren.set(parentId, []);
        roots.push(gapNode);
      }
      gapNodes.get(parentId).children.push(node);
      missingParentChildren.get(parentId).push(node.id);
      continue;
    }
    nodeMap.get(parentId).children.push(node);
  }

  // 3) 排序与深度、泳道
  for (const node of orderedNodes) {
    node.children.sort(compareByStart);
  }
  roots.sort(compareByStart);

  const lanes = [];
  const laneBuckets = [];

  const collectGroupLanes = (nodes, parentId) => {
    if (nodes.length === 0) return;
    const sorted = [...nodes].sort(compareByStart);
    const laneLists = computeLaneAssignment(sorted);
    const parallel = laneLists.length > 1;
    laneLists.forEach((lane, laneIndex) => {
      const laneId = `${parentId || 'root'}::lane-${laneIndex}`;
      for (const node of lane) node.laneId = laneId;
      const record = {
        parentId,
        laneId,
        laneIndex,
        parallel,
        spanIds: lane.map((node) => node.id)
      };
      lanes.push(record);
      laneBuckets.push(record);
    });
  };

  const assignDepthAndLanes = (node, depth) => {
    node.depth = depth;
    if (node.isGap) {
      // 断链缺口节点的子节点按 siblings 泳道处理
      collectGroupLanes(node.children, node.id);
      for (const child of node.children) assignDepthAndLanes(child, depth + 1);
      return;
    }
    if (node.children.length > 0) {
      collectGroupLanes(node.children, node.id);
      for (const child of node.children) assignDepthAndLanes(child, depth + 1);
    }
  };

  collectGroupLanes(roots, null);
  for (const root of roots) assignDepthAndLanes(root, 0);

  // 断链缺口节点起始时间取最小子节点起始时间，便于时间轴展示
  for (const gapNode of gapNodes.values()) {
    const starts = gapNode.children.map((c) => c.startMs).filter((v) => typeof v === 'number');
    gapNode.startMs = starts.length > 0 ? Math.min(...starts) : null;
  }

  const missingParents = Array.from(gapNodes.values()).map((gapNode) => ({
    missingParentId: gapNode.missingParentId,
    gapNodeId: gapNode.id,
    spanIds: [...(missingParentChildren.get(gapNode.missingParentId) || [])],
    reason: gapNode.reason
  }));

  return { roots, lanes, missingParents, cycles };
}
