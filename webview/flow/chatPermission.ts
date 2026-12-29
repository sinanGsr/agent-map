// The card for "may I?" (Allow / Deny) and for a question with options from Claude.
import type { ChatItem, ChatQuestion } from '../../src/shared/chat';
import { answersOf, lineDiff, type DiffLine, type Pick } from './chatModel';
import { h } from './dom';
import { createMarkdown } from './markdown';

export type Permission = Extract<ChatItem, { kind: 'permission' }>;
export type Answer = (allow: boolean, answers?: Record<string, string>) => void;

const TITLES: Record<string, string> = {
  Edit: 'Allow this edit?',
  MultiEdit: 'Allow this edit?',
  NotebookEdit: 'Allow this edit?',
  Write: 'Allow writing this file?',
  Bash: 'Allow this command?',
  ExitPlanMode: 'Go ahead with this plan?',
};
export const titleOf = (p: Permission) => (p.questions?.length ? 'Claude has a question' : TITLES[p.tool] ?? `Allow ${p.tool}?`);

export function permissionCard(p: Permission, answer: Answer): HTMLElement {
  const card = h('div', { class: 'c-ask', role: 'group', 'aria-label': titleOf(p) });
  const send: Answer = (allow, answers) => {
    // The host confirms with a new status; until then a second click must not answer twice.
    card.querySelectorAll<HTMLInputElement>('button, input').forEach((b) => (b.disabled = true));
    answer(allow, answers);
  };
  card.append(...(p.questions?.length ? questionBody(p.id, p.questions, send) : allowBody(p, send)));
  return card;
}

/** One line once it is answered. */
export function answeredLine(p: Permission, answers?: Record<string, string>): HTMLElement {
  const ok = p.status === 'allowed';
  const what = p.questions?.length
    ? [h('b', {}, ok ? 'Answered' : 'Skipped'), h('span', { class: 'c-detail' }, answers ? Object.values(answers).join(' · ') : p.questions[0].question)]
    : [h('b', {}, ok ? 'Allowed' : 'Denied'), h('span', { class: 'c-detail', title: p.detail }, `${p.tool} ${p.tool === 'ExitPlanMode' ? '' : p.detail}`)];
  return h('div', { class: 'c-row' }, h('i', { class: `c-dot ${ok ? 'done' : 'off'}` }), ...what);
}

function allowBody(p: Permission, send: Answer): HTMLElement[] {
  const parts: HTMLElement[] = [h('div', { class: 'c-asktitle' }, titleOf(p))];
  if (p.tool === 'ExitPlanMode') {
    const plan = createMarkdown();
    plan.update(p.command ?? p.detail, false); // the host sends the plan's text as the "command"
    parts.push(plan.el);
  } else {
    if (p.detail && p.detail !== p.command) parts.push(h('div', { class: 'c-askdetail' }, p.detail));
    if (p.command) parts.push(h('pre', { class: 'c-command', tabindex: 0 }, p.command));
  }
  // Above the diff: it changes how the diff is to be read.
  for (const note of p.notes ?? []) parts.push(h('div', { class: 'c-asknote' }, note));
  const allow = h('button', { type: 'button', class: 'c-primary', onclick: () => send(true) }, 'Allow');
  const deny = h('button', { type: 'button', class: 'c-second', onclick: () => send(false) }, 'Deny');
  if (p.diff) {
    // Nobody should allow what is not on the screen yet. Deny is always possible.
    allow.disabled = true;
    parts.push(diffView(p.diff, () => (allow.disabled = deny.disabled))); // both off: denied in the meantime
  }
  parts.push(h('div', { class: 'c-askbuttons' }, allow, deny));
  return parts;
}

const SIGN_NAMES = { '+': 'added: ', '-': 'removed: ', ' ': '' };
/** Far more than the card shows without scrolling. */
const DIFF_CHUNK = 250;
/** `complete`: every line is there. For a normal change that is before this returns. */
function diffView(diff: { before: string; after: string }, complete: () => void): HTMLElement {
  const lines = lineDiff(diff.before, diff.after);
  const body = h('div');
  // Thousands of lines at once would freeze the page: the rest follows right after, piece by piece.
  const more = (from: number) => {
    // Each piece in its own element, so the ones before it need no new layout.
    body.append(h('div', { class: 'c-lines' }, ...lines.slice(from, from + DIFF_CHUNK).map(diffLine)));
    if (from + DIFF_CHUNK < lines.length) setTimeout(() => more(from + DIFF_CHUNK));
    else complete();
  };
  more(0);
  return h('div', { class: 'c-diff', tabindex: 0, role: 'group', 'aria-label': 'The change' }, body);
}
const diffLine = (l: DiffLine) =>
  h('div', { class: l.sign === '+' ? 'add' : l.sign === '-' ? 'del' : 'same' },
    h('span', { class: 'c-sr' }, SIGN_NAMES[l.sign]), h('i', { 'aria-hidden': 'true' }, l.sign), l.text || ' ');

function questionBody(id: string, questions: ChatQuestion[], send: Answer): HTMLElement[] {
  const groups = questions.map((q, i) => questionGroup(`${id}-${i}`, q, () => check(), () => submitNow()));
  const submit = h('button', { type: 'button', class: 'c-primary', onclick: () => submitNow() }, 'Submit');
  const answers = () => answersOf(questions, groups.map((g) => g.pick()));
  const check = () => (submit.disabled = !answers());
  const submitNow = () => {
    const a = answers();
    if (a) send(true, a);
  };
  check();
  return [...groups.map((g) => g.el), h('div', { class: 'c-askbuttons' }, submit,
    h('button', { type: 'button', class: 'c-second', onclick: () => send(false) }, 'Skip'))];
}

function questionGroup(name: string, q: ChatQuestion, changed: () => void, enter: () => void): { el: HTMLElement; pick(): Pick } {
  const type = q.multiSelect ? 'checkbox' : 'radio';
  const input = () => h('input', { type, name, onchange: changed });
  const options = q.options.map((o) => ({ label: o.label, box: input(), text: o.description }));
  const other = input();
  const text = h('input', { type: 'text', class: 'c-other', placeholder: 'Other', 'aria-label': `Other answer: ${q.question}` });
  other.setAttribute('aria-label', 'Other');
  other.addEventListener('change', () => other.checked && text.focus());
  text.addEventListener('input', () => {
    // Typing is choosing.
    other.checked = !!text.value.trim();
    changed();
  });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) enter();
  });
  const el = h('fieldset', {},
    h('legend', {}, q.header && h('span', { class: 'c-tag' }, q.header), q.question),
    ...options.map((o) => h('label', { class: 'c-option' }, o.box, h('span', {}, o.label, o.text && h('small', {}, o.text)))),
    h('div', { class: 'c-option' }, other, text));
  return {
    el,
    pick: () => ({ labels: options.filter((o) => o.box.checked).map((o) => o.label), other: other.checked ? text.value : undefined }),
  };
}
