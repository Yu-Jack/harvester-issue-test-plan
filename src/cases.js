import { createSlugger, plainText } from './headings.js';

// Splits a markdown body at h1-h3 headings, ignoring fenced code blocks. Ids are
// generated in the same order as extractHeadings(), so they match the full view.
export function splitSections(body) {
  const next = createSlugger();
  const sections = [];
  let cur = { level: 0, text: '', id: null, lines: [] };
  let fence = null;
  for (const line of body.split('\n')) {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : f[1];
    const m = !f && !fence && line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (m) {
      sections.push(cur);
      const text = plainText(m[2]);
      cur = { level: m[1].length, text, id: next(text), lines: [] };
      continue;
    }
    cur.lines.push(line);
  }
  sections.push(cur);
  return sections.map(({ lines, ...s }) => ({ ...s, md: lines.join('\n').trim() }));
}

const isCase = (s) => s.level === 2 && /^test case\b/i.test(s.text) && !/^test cases$/i.test(s.text);
const isCaseList = (s) => s.level === 2 && /^test cases$/i.test(s.text);
const isSetup = (s) => s.level === 2 && /setup|environment|prerequisite/i.test(s.text);
const isOverview = (s) => s.level === 2 && /^overview$/i.test(s.text);

// Joins a section and its sub-sections back into one markdown string, with the
// sub-headings demoted to h4 so they don't compete with the card headings.
const withChildren = (sections, i) => {
  const parts = [sections[i].md];
  for (let j = i + 1; j < sections.length && sections[j].level > sections[i].level; j++) {
    parts.push(`#### ${sections[j].text}\n\n${sections[j].md}`);
  }
  return parts.filter(Boolean).join('\n\n');
};

// "Test Case 3: Foo" -> { label: "Test Case 3", title: "Foo" }
const caseTitle = (text) => {
  const m = text.match(/^(test case\s*\d*)\s*[:.\-–]?\s*(.*)$/i);
  return m && m[2] ? { label: m[1], title: m[2] } : { label: text, title: '' };
};

// Splits the body of a case without Steps/Expected sub-headings at the first
// paragraph starting with "Expected" (e.g. "Expected: ...").
const splitExpected = (md) => {
  const m = md.match(/^(?:\*\*)?Expected\b/m);
  if (!m) return { steps: md, expected: '' };
  return { steps: md.slice(0, m.index).trim(), expected: md.slice(m.index).trim() };
};

// Extracts what a tester needs from a plan: background, setup and, per test
// case, what to do (title and intro), how to test (steps) and what to get
// (expected results). Supports both layouts used by the plans:
//   ## Test Case N: title  + ### Steps / ### Expected Results (+ other h3)
//   ## Test Cases          + ### N. title, steps, then "Expected: ..."
export function parsePlan(body) {
  const sections = splitSections(body);
  const out = { overview: '', setup: '', cases: [] };

  sections.forEach((s, i) => {
    if (isOverview(s)) out.overview = withChildren(sections, i);
    else if (isSetup(s)) out.setup = withChildren(sections, i);
    else if (isCase(s)) {
      const c = { id: s.id, ...caseTitle(s.text), goal: s.md, steps: '', expected: '', extra: [] };
      for (let j = i + 1; j < sections.length && sections[j].level > 2; j++) {
        const sub = sections[j];
        if (/^steps?$/i.test(sub.text)) c.steps = sub.md;
        else if (/^expected/i.test(sub.text)) c.expected = sub.md;
        else c.extra.push({ title: sub.text, md: sub.md });
      }
      if (!c.steps && !c.expected) Object.assign(c, splitExpected(c.goal), { goal: '' });
      out.cases.push(c);
    } else if (isCaseList(s)) {
      for (let j = i + 1; j < sections.length && sections[j].level > 2; j++) {
        const sub = sections[j];
        if (sub.level !== 3) continue;
        const m = sub.text.match(/^(\d+)[.)]\s*(.*)$/);
        out.cases.push({
          id: sub.id,
          label: m ? `Test Case ${m[1]}` : 'Test Case',
          title: m ? m[2] : sub.text,
          goal: '',
          ...splitExpected(sub.md),
          extra: [],
        });
      }
    }
  });
  return out;
}
