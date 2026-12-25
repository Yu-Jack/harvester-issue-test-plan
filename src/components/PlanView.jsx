import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeMark from '../rehypeMark.js';
import { extractHeadings, rehypeHeadingIds } from '../headings.js';
import { calloutClass } from '../callouts.js';
import { testCaseIds, useProgress } from '../progress.js';
import CodeBlock from './CodeBlock.jsx';
import CollapseButton from './CollapseButton.jsx';
import Lightbox from './Lightbox.jsx';
import Outline from './Outline.jsx';
import SummaryView from './SummaryView.jsx';
import VerifiedView from './VerifiedView.jsx';
import { tabFromUrl, writeTabToUrl } from '../tab.js';

const VIEW_KEY = 'plan-view';
// Summary is the default; the full plan is one click away.
// A ?tab= in the URL wins over the remembered view.
const loadView = () => {
  const fromUrl = tabFromUrl();
  if (fromUrl) return fromUrl;
  try { return localStorage.getItem(VIEW_KEY) || 'summary'; } catch { return 'summary'; }
};

// Wraps the body nodes following each test-case heading into a container div so
// Full plan view can collapse/expand individual test cases.
function rehypeCaseSections({ testCases }) {
  return (tree) => {
    const out = [];
    const children = tree.children || [];
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      const level = node.type === 'element' && /^h([23])$/.exec(node.tagName)?.[1];
      const id = level && node.properties?.id;
      if (id && testCases.has(id)) {
        out.push(node);
        const body = [];
        const maxLevel = Number(level);
        while (i + 1 < children.length) {
          const next = children[i + 1];
          const nextLevel = next.type === 'element' && /^h([1-3])$/.exec(next.tagName)?.[1];
          if (nextLevel && Number(nextLevel) <= maxLevel) break;
          body.push(children[++i]);
        }
        if (body.length) {
          out.push({ type: 'element', tagName: 'div', properties: { 'data-case-body': id }, children: body });
        }
      } else {
        out.push(node);
      }
    }
    tree.children = out;
  };
}

export default function PlanView({ plan, terms }) {
  const [zoom, setZoom] = useState(null);
  const [view, setView] = useState(loadView);
  const changeView = useCallback((v) => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ }
    writeTabToUrl(v);
  }, []);
  const scrollRoot = useRef(null);
  const headings = useMemo(() => extractHeadings(plan.body), [plan.body]);
  const testCases = useMemo(() => testCaseIds(headings), [headings]);
  const rehypePlugins = useMemo(
    () => [rehypeHeadingIds, [rehypeCaseSections, { testCases }], [rehypeMark, { terms }]],
    [testCases, terms],
  );
  const { done, toggle } = useProgress(plan.id);
  const [collapsed, setCollapsed] = useState(() => new Set());
  useEffect(() => { setCollapsed(new Set()); }, [plan.id]);
  const toggleCollapse = useCallback((id) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const components = useMemo(() => ({
    p: ({ node, children }) => <p className={calloutClass(node)}>{children}</p>,
    h2: ({ id, children }) => (
      <h2 id={id} className={testCases.has(id) ? 'case-heading' : undefined}>
        {testCases.has(id) ? (
          <>
            <input type="checkbox" checked={done.has(id)} onChange={() => toggle(id)} aria-label="Mark as tested" />
            <span>{children}</span>
            <CollapseButton collapsed={collapsed.has(id)} onClick={() => toggleCollapse(id)} />
          </>
        ) : children}
      </h2>
    ),
    h3: ({ id, children }) => (
      <h3 id={id} className={testCases.has(id) ? 'case-heading' : undefined}>
        {testCases.has(id) ? (
          <>
            <input type="checkbox" checked={done.has(id)} onChange={() => toggle(id)} aria-label="Mark as tested" />
            <span>{children}</span>
            <CollapseButton collapsed={collapsed.has(id)} onClick={() => toggleCollapse(id)} />
          </>
        ) : children}
      </h3>
    ),
    div: ({ 'data-case-body': caseId, children, ...props }) => {
      if (caseId && collapsed.has(caseId)) return null;
      return <div {...props}>{children}</div>;
    },
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    table: ({ children }) => <div className="table-wrap"><table>{children}</table></div>,
    img: ({ src, alt }) => (
      <img src={src} alt={alt} className="zoomable" onClick={() => setZoom({ src, alt })} />
    ),
  }), [testCases, done, toggle, collapsed, toggleCollapse]);

  // New plan or view: start from the top.
  useEffect(() => { scrollRoot.current?.scrollTo(0, 0); }, [plan.id, view]);
  // The summary only renders the test cases, so the outline lists only those.
  const outline = useMemo(
    () => (view === 'summary' ? headings.filter((h) => testCases.has(h.id)) : view === 'verified' ? [] : headings),
    [view, headings, testCases],
  );

  return (
    <div className="content" ref={scrollRoot}>
      {zoom && <Lightbox {...zoom} onClose={() => setZoom(null)} />}
      <main>
        <h1 className="plan-title">{plan.title}</h1>
        <p className="meta">
          <a href={`https://github.com/${plan.repo}/issues/${plan.issue}`} target="_blank" rel="noopener noreferrer">
            {plan.repo}#{plan.issue}
          </a>
          {plan.source && <> · <a href={plan.source} target="_blank" rel="noopener noreferrer">original comment</a></>}
        </p>
        <div className="view-bar">
          <div className="view-switch" role="tablist" aria-label="View">
            <button type="button" role="tab" className={view === 'summary' ? 'active' : ''} aria-selected={view === 'summary'} title="What to do, how to test, and expected results" onClick={() => changeView('summary')}>
              Summary
            </button>
            <button type="button" role="tab" className={view === 'full' ? 'active' : ''} aria-selected={view === 'full'} title="Full test plan document" onClick={() => changeView('full')}>
              Full plan
            </button>
            {plan.verified && (
              <button type="button" role="tab" className={view === 'verified' ? 'active' : ''} aria-selected={view === 'verified'} title="Recorded run: input, output, and match" onClick={() => changeView('verified')}>
                Verified
              </button>
            )}
          </div>
        </div>
        {view === 'verified' && plan.verified
          ? <VerifiedView verified={plan.verified} />
          : view === 'summary' || (view === 'verified' && !plan.verified)
          ? <SummaryView plan={plan} terms={terms} done={done} toggle={toggle} collapsed={collapsed} toggleCollapse={toggleCollapse} onZoom={setZoom} />
          : <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={components}>{plan.body}</ReactMarkdown>}
      </main>
      <Outline key={view} headings={outline} scrollRoot={scrollRoot} testCases={testCases} done={done} toggle={toggle} />
    </div>
  );
}
