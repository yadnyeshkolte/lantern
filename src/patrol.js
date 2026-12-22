import { AgentWorkflowRunner, OmegaRuntime, defineTool } from '@future-agi/omega-core';

import { planDependencies } from './dependency-queue.js';
import { rankFinding } from './finding-rank.js';

export async function runPatrol({ directory, projectKey, log = async () => {}, scout, triage }) {
  let findings = [];
  let decisions = [];
  let queue = [];
  const ranSteps = new Set();
  const runtime = new OmegaRuntime();
  const steps = [
    ['scout', async () => {
      ranSteps.add('scout');
      findings = await scout({ projectKey, directory, log });
      return findings;
    }],
    ['triage', async () => {
      ranSteps.add('triage');
      decisions = await triage(findings, { log });
      return decisions;
    }],
    ['queue', async () => {
      ranSteps.add('queue');
      const decisionMap = new Map(decisions.map((item) => [item.fingerprint, item]));
      const plans = await planDependencies(findings, decisionMap, directory);
      decisions = [...decisionMap.values()];
      const sonar = findings.filter((finding) => finding.tool === 'sonar' && decisionMap.get(finding.fingerprint)?.decision === 'auto-fix')
        .sort(rankFinding);
      const osv = plans.map(({ finding, ...plan }) => ({ ...finding, ...plan }))
        .sort((a, b) => Number(Boolean(a.breaking)) - Number(Boolean(b.breaking)) || rankFinding(a, b));
      queue = [...sonar, ...osv];
      return queue;
    }],
  ];
  for (const [name, execute] of steps) {
    runtime.tools.register(defineTool({ name, description: `Run Lantern patrol ${name} step`, inputSchema: { type: 'object' }, execute }));
  }
  const workflow = {
    id: 'lantern-patrol',
    name: 'Lantern patrol',
    nodes: [
      { id: 'input', kind: 'input' },
      { id: 'scout', kind: 'tool', config: { tool: 'scout' } },
      { id: 'triage', kind: 'tool', config: { tool: 'triage' } },
      { id: 'queue', kind: 'tool', config: { tool: 'queue' } },
      { id: 'output', kind: 'output' },
    ],
    edges: ['input:scout', 'scout:triage', 'triage:queue', 'queue:output'].map((edge, index) => {
      const [source, target] = edge.split(':');
      return { id: `e${index + 1}`, source, target };
    }),
  };
  const runner = new AgentWorkflowRunner({ runtime });
  const result = await runner.run(workflow, { input: {} });
  for (const name of ['scout', 'triage', 'queue']) {
    if (!ranSteps.has(name)) {
      const status = result?.status === undefined ? '' : ` (workflow status: ${result.status})`;
      throw new Error(`Patrol workflow step '${name}' did not run${status}`);
    }
  }
  const failed = result.steps?.findLast((step) => step.status === 'failed');
  if (failed) throw new Error(`Patrol workflow step '${failed.nodeId}' failed: ${failed.error}`);
  return { findings, decisions, queue };
}

export default runPatrol;
