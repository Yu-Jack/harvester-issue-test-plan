import { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeMark from '../rehypeMark.js';
import { calloutClass } from '../callouts.js';
import { parsePlan } from '../cases.js';
import { useStoredSet } from '../progress.js';
import CodeBlock from './CodeBlock.jsx';
import CollapseButton from './CollapseButton.jsx';

function Md({ children, terms, onZoom }) {
  const rehypePlugins = useMemo(() => [[rehypeMark, { terms }]], [terms]);
  const components = useMemo(() => ({
    p: ({ node, children: c }) => <p className={calloutClass(node)}>{c}</p>,
    pre: ({ children: c }) => <CodeBlock>{c}</CodeBlock>,
    table: ({ children: c }) => <div className="table-wrap"><table>{c}</table></div>,
    img: ({ src, alt }) => <img src={src} alt={alt} className="zoomable" onClick={() => onZoom({ src, alt })} />,
  }), [onZoom]);
  if (!children) return null;
  return <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={components}>{children}</ReactMarkdown>;
}

function Part({ n, label, className, children }) {
  return (
    <div className={`case-part ${className}`}>
      <div className="part-label"><span className="part-num">{n}</span>{label}</div>
      <div className="part-body">{children}</div>
    </div>
  );
}

// One card per test case with the three things a tester needs:
// what to do, how to test it, and what the result should be.
export default function SummaryView({ plan, terms, done, toggle, collapsed, toggleCollapse, onZoom }) {
  const { overview, setup, cases } = useMemo(() => parsePlan(plan.body), [plan.body]);
  const { items: openDetails, set: setDetailsOpen } = useStoredSet(`plan-details-open:${plan.id}`);
  const md = (text) => <Md terms={terms} onZoom={onZoom}>{text}</Md>;

  if (!cases.length) return <p className="meta">No test cases found in this plan, switch to Full Doc.</p>;

  return (
    <div className="summary">
      {overview && (
        <details
          className="summary-extra"
          open={openDetails.has('overview')}
          onToggle={(e) => setDetailsOpen('overview', e.currentTarget.open)}
        >
          <summary>Background</summary>
          {md(overview)}
        </details>
      )}
      {setup && (
        <details
          className="summary-extra"
          open={openDetails.has('setup')}
          onToggle={(e) => setDetailsOpen('setup', e.currentTarget.open)}
        >
          <summary>Before you start: setup</summary>
          {md(setup)}
        </details>
      )}
      {cases.map((c) => {
        const isCollapsed = collapsed.has(c.id);
        return (
          <section key={c.id} id={c.id} className={`case-card${done.has(c.id) ? ' done' : ''}${isCollapsed ? ' collapsed' : ''}`}>
            <h2 className="case-card-title">
              <input type="checkbox" checked={done.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Mark ${c.label} as tested`} />
              {c.label}
              {isCollapsed && c.title && <span className="v-case-title">{c.title}</span>}
              <CollapseButton collapsed={isCollapsed} onClick={() => toggleCollapse(c.id)} />
            </h2>
            {!isCollapsed && (
              <>
                <Part n="1" label="What to do" className="part-goal">
                  {c.title && <p className="case-goal-title">{c.title}</p>}
                  {md(c.goal)}
                </Part>
                <Part n="2" label="How to test" className="part-steps">
                  {c.steps ? md(c.steps) : <p className="meta">No steps.</p>}
                </Part>
                <Part n="3" label="What you should get" className="part-expected">
                  {c.expected ? md(c.expected) : <p className="meta">No expected results.</p>}
                </Part>
                {c.extra.map((x) => {
                  const key = `${c.id}:${x.title}`;
                  return (
                    <details
                      key={x.title}
                      className="summary-extra"
                      open={openDetails.has(key)}
                      onToggle={(e) => setDetailsOpen(key, e.currentTarget.open)}
                    >
                      <summary>{x.title}</summary>
                      {md(x.md)}
                    </details>
                  );
                })}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
