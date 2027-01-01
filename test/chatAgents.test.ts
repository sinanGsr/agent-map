import { describe, expect, it } from 'vitest';
import type { ChatAgent } from '../src/shared/chat';
import { agentNews, agentsLine, agentsOpen, kindShown, workingWith } from '../webview/flow/chatAgents';

const team = (...states: ChatAgent['status'][]): ChatAgent[] => states.map((status, i) => ({ id: `a${i}`, name: `Agent ${i}`, color: i, status }));

it('says in one line how far the agents are', () => {
  expect([team('running'), team('running', 'running'), team('done', 'running', 'running'), team('done', 'done', 'done'), team('done', 'failed', 'running'), team('failed')].map(agentsLine))
    .toEqual(['1 agent working', '2 agents working', '3 agents, 1 done', '3 agents done', '3 agents, 1 done, 1 failed', '1 agent, 1 failed']);
});

it('counts only the ones that work in "Working…"', () => {
  expect([team(), team('done'), team('done', 'running'), team('running', 'running')].map(workingWith))
    .toEqual(['Working…', 'Working…', 'Working… with 1 agent', 'Working… with 2 agents']);
});

it('is open for a short list until the work is over, and then does what the user chose', () => {
  const [four, five] = [team('running', 'running', 'done', 'done'), team('running', 'running', 'running', 'done', 'done')];
  expect([agentsOpen(undefined, four, true), agentsOpen(undefined, five, true)]).toEqual([true, false]);
  // In the background they go on after Claude's own answer.
  expect(agentsOpen(undefined, four, false)).toBe(true);
  expect([agentsOpen(undefined, team('done'), true), agentsOpen(undefined, team('done'), false)]).toEqual([true, false]);
  expect([agentsOpen(true, team('done'), false), agentsOpen(false, four, true)]).toEqual([true, false]);
});

it('names only a special kind of agent', () => {
  expect([kindShown('general-purpose'), kindShown(undefined), kindShown('Explore')]).toEqual(['', '', 'Explore']);
});

describe('what is said aloud', () => {
  it('is the start and the end, once each', () => {
    expect(agentNews(null, team('running'))).toBe('start');
    expect(agentNews('start', team('done', 'running'))).toBeNull();
    expect(agentNews('start', team('done', 'done'))).toBe('end');
    expect(agentNews('end', team('done', 'done'))).toBeNull();
    expect(agentNews('end', team('done', 'running'))).toBe('start');
  });
  it('is nothing for agents that were finished before the map was opened, or an empty list', () => {
    expect([agentNews(null, team('done')), agentNews('start', [])]).toEqual([null, null]);
  });
});
