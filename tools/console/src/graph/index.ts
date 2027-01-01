import type { Graph, RunManifest, WorkflowFile } from '../types'
import { parseScript, parseSkill } from './parseScript'
import { parseYaml } from './parseYaml'

export { parseScript, parseSkill, readMeta, kindOf, nodeId } from './parseScript'
export type { ScriptMeta } from './parseScript'
export { parseYaml } from './parseYaml'
export { overlayRun, agentsOf, agentEnd, runBounds, stateAt, isStalled, labelOf } from './overlayRun'
export { classify, findingsOf, firedOn, hasCause } from './cause'
export type { Cause, CauseVerdict, Finding, RunResult } from './cause'
export { isLive, sessionLimit } from './signals'
export { purposeOf, firstSentence } from './purpose'
export { layout, nodeSize, NODE_W, NODE_H, GATE_H } from './layout'
export type { Layout, Lane, LaidOutNode } from './layout'

/** One graph from whichever source we have: a workflow file, else a run's own script. */
export function graphFor(wf: WorkflowFile | undefined, run: RunManifest | undefined): Graph {
  if (wf?.kind === 'yaml') return parseYaml(wf.source)
  if (wf?.kind === 'skill') return parseSkill(wf.name)
  if (wf?.kind === 'script') return parseScript(wf.source)
  if (run?.script) return parseScript(run.script)
  const phases = (run?.phases ?? []).map((p) => p.title ?? '')
  const phaseDetails: Record<string, string> = {}
  for (const p of run?.phases ?? []) if (p.title && p.detail) phaseDetails[p.title] = p.detail
  return { name: run?.workflowName, phases, phaseDetails, nodes: [], edges: [] }
}
