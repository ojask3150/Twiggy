import { Brand } from "@/components/Brand";

export function WorkspaceSkeleton() {
  return (
    <div
      className="skeleton-shell"
      role="status"
      aria-busy="true"
      aria-label="Setting your table"
    >
      <span className="sr-only">Setting your table... thoda wait.</span>
      <div className="skeleton-topbar" aria-hidden="true">
        <Brand href={null} />
        <div className="skeleton-row">
          <span className="skeleton-block skeleton-pill" />
          <span className="skeleton-block skeleton-pill" />
          <span className="skeleton-block skeleton-pill" />
        </div>
      </div>
      <div className="skeleton-layout" aria-hidden="true">
        <div className="skeleton-panel">
          <div className="skeleton-block skeleton-line-lg" style={{ width: "46%" }} />
          <div className="skeleton-block skeleton-line" style={{ width: "64%" }} />
          <div className="skeleton-block skeleton-bubble" />
          <div className="skeleton-block skeleton-bubble is-short" />
          <div className="skeleton-grid">
            <div className="skeleton-block skeleton-tile" />
            <div className="skeleton-block skeleton-tile" />
          </div>
          <div className="skeleton-block skeleton-line" style={{ width: "78%" }} />
        </div>
        <div className="skeleton-side">
          <div className="skeleton-card">
            <div className="skeleton-block skeleton-line-lg" style={{ width: "48%" }} />
            <div className="skeleton-block skeleton-line" style={{ width: "84%", marginTop: 14 }} />
            <div className="skeleton-block skeleton-tile" style={{ height: 86, marginTop: 14 }} />
          </div>
          <div className="skeleton-card">
            <div className="skeleton-block skeleton-line-lg" style={{ width: "58%" }} />
            <div className="skeleton-block skeleton-line" style={{ width: "90%", marginTop: 14 }} />
            <div className="skeleton-block skeleton-line" style={{ width: "72%", marginTop: 10 }} />
          </div>
        </div>
      </div>
    </div>
  );
}

export function HomeSkeleton() {
  return (
    <div
      className="skeleton-shell"
      role="status"
      aria-busy="true"
      aria-label="Opening your Home"
    >
      <span className="sr-only">Opening your Home... thoda wait.</span>
      <div className="skeleton-topbar" aria-hidden="true">
        <Brand href={null} />
        <div className="skeleton-row">
          <span className="skeleton-block skeleton-pill" />
          <span className="skeleton-block skeleton-pill" />
        </div>
      </div>
      <div className="home-skeleton" aria-hidden="true">
        <div className="skeleton-card">
          <div className="skeleton-block skeleton-line-lg" style={{ width: "34%" }} />
          <div className="skeleton-block skeleton-line" style={{ width: "52%", marginTop: 14 }} />
          <div className="skeleton-row" style={{ marginTop: 14 }}>
            <span className="skeleton-block skeleton-pill" />
            <span className="skeleton-block skeleton-pill" />
          </div>
        </div>
        <div className="skeleton-row">
          <span className="skeleton-block skeleton-pill" />
          <span className="skeleton-block skeleton-pill" />
          <span className="skeleton-block skeleton-pill" />
          <span className="skeleton-block skeleton-pill" />
        </div>
        <div className="skeleton-grid">
          <div className="skeleton-block skeleton-tile" style={{ height: 260 }} />
          <div className="skeleton-block skeleton-tile" style={{ height: 260 }} />
          <div className="skeleton-block skeleton-tile" style={{ height: 260 }} />
          <div className="skeleton-block skeleton-tile" style={{ height: 260 }} />
        </div>
      </div>
    </div>
  );
}

export function ProfileSkeleton() {
  return (
    <div
      className="skeleton-shell"
      role="status"
      aria-busy="true"
      aria-label="Opening your profile"
    >
      <span className="sr-only">Opening your profile... thoda wait.</span>
      <div className="skeleton-topbar" aria-hidden="true">
        <Brand href={null} />
        <span className="skeleton-block skeleton-pill" />
      </div>
      <div className="skeleton-layout" aria-hidden="true">
        <div className="skeleton-panel">
          <div className="skeleton-block skeleton-line-lg" style={{ width: "38%" }} />
          <div className="skeleton-block skeleton-line" style={{ width: "72%" }} />
          <div className="skeleton-row">
            <span className="skeleton-block skeleton-pill" />
            <span className="skeleton-block skeleton-pill" />
            <span className="skeleton-block skeleton-pill" />
          </div>
          <div className="skeleton-row">
            <span className="skeleton-block skeleton-pill" />
            <span className="skeleton-block skeleton-pill" />
            <span className="skeleton-block skeleton-pill" />
            <span className="skeleton-block skeleton-pill" />
          </div>
          <div className="skeleton-grid">
            <div className="skeleton-block skeleton-tile" style={{ height: 54 }} />
            <div className="skeleton-block skeleton-tile" style={{ height: 54 }} />
          </div>
          <div className="skeleton-block skeleton-tile" style={{ height: 54 }} />
          <div className="skeleton-block skeleton-tile" style={{ height: 54 }} />
        </div>
        <div className="skeleton-side">
          <div className="skeleton-card">
            <div className="skeleton-block skeleton-line-lg" style={{ width: "62%" }} />
            <div className="skeleton-block skeleton-line" style={{ width: "92%", marginTop: 14 }} />
            <div className="skeleton-block skeleton-line" style={{ width: "72%", marginTop: 10 }} />
          </div>
          <div className="skeleton-card">
            <div className="skeleton-block skeleton-line-lg" style={{ width: "50%" }} />
            <div className="skeleton-block skeleton-tile" style={{ height: 74, marginTop: 14 }} />
          </div>
        </div>
      </div>
    </div>
  );
}
