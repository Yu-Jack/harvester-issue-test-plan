import { snippet } from '../search.js';

// Verified = has a recorded run (verified/<plan-id>.json) and every step matched.
const isVerified = (p) => {
  const steps = p.verified?.cases.flatMap((c) => c.steps) ?? [];
  return steps.length > 0 && steps.every((s) => s.result === 'matched');
};

export default function PlanList({ hits, terms, current }) {
  if (!hits.length) return <div className="empty">No matching test plan.</div>;
  return hits.map((p) => (
    <a key={p.id} href={`#${p.id}`} className={p.id === current ? 'active' : ''}>
      <div className="num">
        {isVerified(p) && <span className="verified-dot" role="img" aria-label="Verified" title="Verified" />}
        {p.repo}#{p.issue}
      </div>
      <div>{p.title}</div>
      {terms.length > 0 && <div className="snip">{snippet(p, terms)}</div>}
    </a>
  ));
}
