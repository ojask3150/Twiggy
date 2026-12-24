"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { AuthForm } from "@/components/AuthForm";
import { Brand } from "@/components/Brand";
import { EffectsToggle } from "@/components/EffectsToggle";
import { GuestForm } from "@/components/GuestForm";
import { ArrowRightIcon } from "@/components/Icons";
import { loadAuth, startAuth } from "@/lib/storage";

type EntryTab = "guest" | "login" | "signup";

const TABS: ReadonlyArray<{ id: EntryTab; label: string }> = [
  { id: "guest", label: "Guest" },
  { id: "login", label: "Log in" },
  { id: "signup", label: "Sign up" },
];

export function EntryScreen() {
  const router = useRouter();
  const [tab, setTab] = useState<EntryTab>("guest");
  const [expired, setExpired] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
    const params = new URLSearchParams(window.location.search);
    if (params.get("expired") === "1") setExpired(true);
    if (loadAuth()) router.replace("/chat");
  }, [router]);

  function handleSuccess(token: string) {
    startAuth(token);
    router.replace("/chat");
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const order = TABS.map((item) => item.id);
    const current = order.indexOf(tab);
    let next = current;

    if (event.key === "ArrowRight") next = (current + 1) % order.length;
    else if (event.key === "ArrowLeft") next = (current - 1 + order.length) % order.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = order.length - 1;
    else return;

    event.preventDefault();
    setTab(order[next]);
    document.getElementById(`tab-${order[next]}`)?.focus();
  }

  return (
    <main className="entry-shell" id="main-content" data-hydrated={hydrated ? "true" : "false"}>
      <div className="entry-grid">
        <section className="entry-hero" aria-labelledby="entry-title">
          <Brand />

          <div className="hero-copy">
            <p className="eyebrow">Your food-ordering genie</p>
            <h1 id="entry-title" className="hero-title">
              Hungry?
              <span className="hero-title-accent">Just say it.</span>
            </h1>
            <p className="hero-lede">
              Tell Genie what you feel like eating. It searches real restaurants, respects your
              diet and allergies, and only places an order after you say yes.
            </p>
          </div>

          <div className="filter-row" aria-hidden="true">
            <span className="filter-chip filter-chip-ink">All</span>
            <span className="filter-chip">🍛 Biryani</span>
            <span className="filter-chip">🥘 South Indian</span>
            <span className="filter-chip">🍮 Desserts</span>
            <span className="filter-chip">🥗 Healthy</span>
          </div>

          <div className="food-collage" aria-hidden="true">
            <div className="food-card food-card-main">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className="food-card-img"
                src="/dishes/hyderabadi-chicken-biryani.webp"
                alt=""
                width={400}
                height={600}
                loading="eager"
                fetchPriority="high"
                decoding="async"
              />
              <span className="food-tag food-tag-dark">Biryani · 24 min</span>
              <span className="food-card-btn">
                <ArrowRightIcon width={20} height={20} />
              </span>
            </div>
            <div className="food-card food-card-side">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className="food-card-img"
                src="/dishes/masala-dosa.webp"
                alt=""
                width={400}
                height={600}
                loading="eager"
                decoding="async"
              />
              <span className="food-tag">Masala dosa</span>
            </div>
            <div className="food-card food-card-sweet">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className="food-card-img"
                src="/dishes/gulab-jamun.webp"
                alt=""
                width={450}
                height={600}
                loading="lazy"
                decoding="async"
              />
              <span className="food-tag">Gulab jamun</span>
            </div>
          </div>

          <ul className="hero-points">
            <li>
              <span className="point-dot" />
              Respects your diet and allergens
            </li>
            <li>
              <span className="point-dot" />
              Shows the tools it calls, with timing
            </li>
            <li>
              <span className="point-dot" />
              Never places an order without your yes
            </li>
          </ul>
        </section>

        <section className="entry-panel" aria-labelledby="entry-form-title">
          <div className="form-card">
            <div className="form-head">
              <p className="eyebrow">Start here</p>
              <h2 id="entry-form-title">Set your table</h2>
              <p>Tell us how you eat. Genie remembers it for every suggestion.</p>
            </div>

            {expired ? (
              <div className="form-notice" role="status">
                Your previous table session ended. Set a fresh one below.
              </div>
            ) : null}

            <div className="segmented" role="tablist" aria-label="How to start" onKeyDown={handleTabKeyDown}>
              {TABS.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    id={`tab-${item.id}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls="entry-panel"
                    tabIndex={active ? 0 : -1}
                    className={`segmented-item${active ? " is-active" : ""}`}
                    onClick={() => setTab(item.id)}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div
              id="entry-panel"
              role="tabpanel"
              aria-labelledby={`tab-${tab}`}
              className="entry-panel-body"
            >
              {tab === "guest" ? (
                <GuestForm onSuccess={handleSuccess} />
              ) : (
                <AuthForm key={tab} mode={tab} onSuccess={handleSuccess} />
              )}
            </div>
          </div>

          <p className="fineprint">
            Genie only orders after you confirm. No surprise checkout, ever.
          </p>
          <EffectsToggle className="effects-toggle-entry" />
        </section>
      </div>
    </main>
  );
}
