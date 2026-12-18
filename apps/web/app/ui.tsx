import type { ReactNode } from "react";

export function Hero({
  title,
  description,
  status,
  action,
  illustrated = false,
}: {
  title: string;
  description: string;
  status?: string;
  action?: ReactNode;
  illustrated?: boolean;
}) {
  return (
    <div className={illustrated ? "hero hero-illustrated" : "hero"}>
      <div className="hero-text">
        {status && <span className="pill">{status}</span>}
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action && <div className="hero-actions">{action}</div>}
    </div>
  );
}

export function Panel({
  title,
  detail,
  className = "",
  children,
}: {
  title: string;
  detail?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`panel pad ${className}`}>
      <div className="section-head">
        <h2>{title}</h2>
        {detail && <small>{detail}</small>}
      </div>
      {children}
    </section>
  );
}

export function Details({ rows }: { rows: [string, ReactNode, string?][] }) {
  return (
    <dl className="kv">
      {rows.map(([label, value, key]) => (
        <div key={key ?? label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Progress({ stage }: { stage: number }) {
  const active = [0, 1, 2, 2, 3, 3, 4, 4][stage];
  return (
    <ol className="process" aria-label="Tender progress">
      {["Bids", "Reveal", "Award & fund", "Delivery", "Settlement"].map(
        (label, index) => (
          <li
            key={label}
            className={
              index < active ? "done" : index === active ? "active" : ""
            }
            aria-current={index === active ? "step" : undefined}
          >
            {label}
          </li>
        ),
      )}
    </ol>
  );
}
