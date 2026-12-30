/**
 * 观微（Guanwei）静态脱敏合成数据源（static-demo）。
 * 实现 DataSource 契约，所有读取均返回深拷贝，避免 UI 误改源数据。
 */

import { DATASET } from '../data.mjs';
import { SOURCE_KINDS, SourceError } from './source-contract.mjs';

export const STATIC_SOURCE_VERSION = '1.0.0';

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function createStaticSource(dataset = DATASET) {
  const base = dataset && Array.isArray(dataset.projects) ? dataset : DATASET;
  const projects = base.projects;

  const findProject = (projectId) => projects.find((project) => project.id === projectId) || null;

  const flattenRuns = () =>
    projects.flatMap((project) =>
      (project.runs || []).map((run) => ({
        ...run,
        projectId: run.projectId || project.id
      }))
    );

  return {
    kind: SOURCE_KINDS.STATIC_DEMO,
    version: STATIC_SOURCE_VERSION,
    datasetVersion: base.version || 'unknown',

    async listProjects() {
      return projects.map((project) => ({
        id: project.id,
        name: project.name,
        owner: project.owner || null,
        subtitle: project.subtitle || '',
        hosts: clone(project.hosts || []),
        runsCount: (project.runs || []).length
      }));
    },

    async listRuns(projectId) {
      const project = findProject(projectId);
      if (!project) throw new SourceError('PROJECT_NOT_FOUND', `未找到项目 ${String(projectId)}`);
      return clone(project.runs || []).map((run) => ({ ...run, projectId: project.id }));
    },

    async getTrace(runId) {
      const run = flattenRuns().find((item) => item.id === runId);
      if (!run) throw new SourceError('TRACE_NOT_FOUND', `未找到运行记录 ${String(runId)}`);
      return clone(run);
    },

    async listEvals(projectId) {
      const project = findProject(projectId);
      if (!project) throw new SourceError('PROJECT_NOT_FOUND', `未找到项目 ${String(projectId)}`);
      return clone(project.evals || { cases: [] });
    }
  };
}
