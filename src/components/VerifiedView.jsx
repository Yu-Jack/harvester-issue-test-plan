import { useEffect, useState } from 'react';
import CodeBlock from './CodeBlock.jsx';
import CollapseButton from './CollapseButton.jsx';

const LABEL = { matched: 'Matched', mismatched: 'Mismatched', skipped: 'Not run' };

const Block = ({ title, text }) => (
  <div className="v-block">
    <div className="v-label">{title}</div>
    <CodeBlock><code>{text}</code></CodeBlock>
  </div>
);

const caseResult = (steps) => {
  if (steps.some((s) => s.result === 'mismatched')) return 'mismatched';
  if (steps.length && steps.every((s) => s.result === 'matched')) return 'matched';
  return 'skipped';
};

// Recorded run of the plan: per step the exact input, the real output, the
// expected output and whether they matched. Data comes from verified/<plan-id>.json.
export default function VerifiedView({ verified }) {
  const [collapsed, setCollapsed] = useState(() => new Set());
  useEffect(() => { setCollapsed(new Set()); }, [verified]);
  const toggleCollapse = (label) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(label)) next.add(label);
      return next;
    });
  };
  const all = verified.cases.flatMap((c) => c.steps);
  const count = (r) => all.filter((s) => s.result === r).length;
  return (
    <div className="verified">
      <div className="v-summary">
        <strong>{count('matched')}/{all.length}</strong> steps matched
        {count('mismatched') > 0 && <> · <span className="v-bad">{count('mismatched')} mismatched</span></>}
        {count('skipped') > 0 && <> · {count('skipped')} not run</>}
        <div className="meta">
          {verified.environment}{verified.verifiedAt && <> · verified {verified.verifiedAt}</>}
        </div>
      </div>
      {verified.cases.map((c) => {
        const r = caseResult(c.steps);
        const isCollapsed = collapsed.has(c.label);
        return (
          <section key={c.label} className={`case-card${isCollapsed ? ' collapsed' : ''}`}>
            <h2 className="case-card-title">
              {c.label}{c.title && <span className="v-case-title">{c.title}</span>}
              <span className={`v-badge ${r}`}>{LABEL[r]}</span>
              <CollapseButton collapsed={isCollapsed} onClick={() => toggleCollapse(c.label)} />
            </h2>
            {!isCollapsed && c.steps.map((s, i) => (
              <div key={i} className={`v-step ${s.result}`}>
                <div className="v-step-head">
                  <span className="v-step-no">Step {s.step ?? i + 1}</span>
                  <span className="v-step-desc">{s.description}</span>
                  <span className={`v-badge ${s.result}`}>{LABEL[s.result]}</span>
                </div>
                <Block title="Input" text={s.input} />
                <Block title="Output" text={s.output} />
                <Block title="Expected" text={s.expected} />
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}
