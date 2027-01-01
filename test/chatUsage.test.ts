import { describe, expect, it } from 'vitest';
import { parseLimits, parseUsage } from '../src/chat/info';
import { Protocol } from '../src/chat/protocol';
import { usageBars } from '../webview/flow/chatUsage';

const now = Date.parse('2027-01-01T16:00:00Z');
const later = now + 3600_000;

describe('how much of the plan is used', () => {
  // Both as Claude Code 2.1.358 sends them: one counts to 100, the other to 1.
  it('reads the answer and the event alike', () => {
    const want = { fiveHour: { used: 11, resetsAt: 1798828200000 }, week: { used: 42, resetsAt: 1799049600000 } };
    expect(parseUsage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 11, resets_at: '2027-01-01T18:30:00+00:00' }, seven_day: { utilization: 42, resets_at: '2027-01-04T08:00:00+00:00' }, seven_day_opus: null } })).toEqual(want);
    const info = { unifiedWindows: { five_hour: { utilization: 0.11, resetsAt: 1798828200 }, seven_day: { utilization: 0.42, resetsAt: 1799049600 } } };
    expect(parseLimits(info)).toEqual(want);
    expect(new Protocol({} as never).line(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info }))).toEqual([{ type: 'usage', usage: want }]);
  });

  it('shows nothing for an API key, and keeps what it knows when an answer says nothing', () => {
    expect(parseUsage({ rate_limits_available: false, rate_limits: null })).toEqual({});
    expect([parseUsage(undefined), parseUsage({}), parseLimits({ status: 'allowed' }), parseLimits({ unifiedWindows: { five_hour: null } })]).toEqual([undefined, undefined, undefined, undefined]);
    expect(usageBars({}, now)).toEqual([]);
  });

  it('shows what is used, and the week only when that is nearly all', () => {
    const bars = (five: number, week: number) => usageBars({ fiveHour: { used: five, resetsAt: later }, week: { used: week, resetsAt: later } }, now).map((b) => [b.name, b.used, b.level]);
    expect(bars(11, 42)).toEqual([['5h', 11, '']]);
    expect(bars(80, 95)).toEqual([['5h', 80, 'high'], ['Week', 95, 'full']]);
    expect(usageBars({ week: { used: 1, resetsAt: later } }, now)).toHaveLength(1);
  });

  it('does not show a limit that has started again', () => {
    expect(usageBars({ fiveHour: { used: 99, resetsAt: now } }, now)).toEqual([]);
  });
});
