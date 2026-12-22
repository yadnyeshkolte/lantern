import { AgentWorkflowRunner, OmegaRuntime, defineTool } from '@future-agi/omega-core';

import { planDependencies } from './dependency-queue.js';

const severity = { BLOCKER: 0, CRITICAL: 1, MAJOR: 2 };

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
      const eligible = findings.filter((finding) => decisionMap.get(finding.fingerprint)?.decision === 'auto-fix');
      const sonar = eligible.filter((finding) => finding.tool === 'sonar')
        .sort((a, b) => (severity[a.severity] ?? 3) - (severity[b.severity] ?? 3));
      const osv = eligible.filter((finding) => finding.tool === 'osv')
        .sort((a, b) => (severity[a.severity] ?? 3) - (severity[b.severity] ?? 3));
      const packageSeen = new Set();
      queue = [...sonar, ...osv.filter((finding) => {
        if (packageSeen.has(finding.package) || !plans.has(finding.package)) return false;
        packageSeen.add(finding.package);
        return true;
      }).map((finding) => ({ ...finding, ...plans.get(finding.package) }))];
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
  return { findings, decisions, queue };
}

export default runPatrol;
