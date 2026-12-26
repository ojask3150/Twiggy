"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Brand } from "@/components/Brand";
import { CuisineChips } from "@/components/CuisineChips";
import { DishCard } from "@/components/DishCard";
import { EffectsToggle } from "@/components/EffectsToggle";
import { HeroPhotoCards } from "@/components/HeroPhotoCards";
import { ArrowRightIcon, CartIcon } from "@/components/Icons";
import { HomeSkeleton } from "@/components/LoadingSkeleton";
import { PicksRail } from "@/components/PicksRail";
import { RestaurantCard } from "@/components/RestaurantCard";
import { apiJson, isAbortError } from "@/lib/api";
import {
  allergenLabel,
  CUISINE_EMOJI,
  dietLabel,
  type Cuisine,
  type HeroDishChoice,
} from "@/lib/constants";
import { getAvailableCuisines, isCuisineAvailable } from "@/lib/cuisineAvailability";
import {
  clearIntent,
  intentToFilter,
  loadIntent,
  saveChatDraft,
  saveIntent,
} from "@/lib/intent";
import { friendlyError, isAuthError } from "@/lib/messages";
import { clearAuth, loadAuth, type StoredAuth } from "@/lib/storage";
import { cartItemCount } from "@/lib/turnState";
import type {
  Cart,
  MenuResult,
  Profile,
  RestaurantResult,
  RestaurantSearchResponse,
} from "@/lib/types";

type BootState = "loading" | "ready" | "error";

export function HomeScreen() {
  const router = useRouter();
  const [bootState, setBootState] = useState<BootState>("loading");
  const [bootError, setBootError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);

  const [activeCuisine, setActiveCuisine] = useState<Cuisine | "All">("All");
  const [activeQuery, setActiveQuery] = useState("");
  const [vegOnly, setVegOnly] = useState(false);

  const [restaurants, setRestaurants] = useState<RestaurantResult[] | null>(null);
  const [total, setTotal] = useState(0);
  const [hint, setHint] = useState<string | null>(null);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [resultsError, setResultsError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [openRestaurant, setOpenRestaurant] = useState<RestaurantResult | null>(null);
  const [menu, setMenu] = useState<MenuResult | null>(null);
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const menuRequestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      menuRequestRef.current += 1;
    };
  }, []);

  async function loadHome(stored: StoredAuth) {
    setBootState("loading");
    setBootError(null);
    setToken(stored.token);
    try {
      const [nextProfile, nextCart] = await Promise.all([
        apiJson<Profile>("/api/profile", { token: stored.token }),
        apiJson<Cart>("/api/cart", { token: stored.token }).catch(() => null),
      ]);
      if (!mountedRef.current) return;
      const filter = intentToFilter(loadIntent());
      setProfile(nextProfile);
      setCart(nextCart);
      setActiveCuisine(filter.cuisine);
      setActiveQuery(filter.query);
      setBootState("ready");
    } catch (caught) {
      if (!mountedRef.current) return;
      if (isAuthError(caught)) {
        clearAuth();
        router.replace("/?expired=1");
        return;
      }
      setBootError(friendlyError(caught, "Could not open Home. Please try again."));
      setBootState("error");
    }
  }

  useEffect(() => {
    const stored = loadAuth();
    if (!stored) {
      router.replace("/");
      return;
    }
    void loadHome(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  const cuisineAvailable =
    !profile || activeCuisine === "All"
      ? true
      : isCuisineAvailable(profile.city, activeCuisine);
  const availableCuisines = profile ? getAvailableCuisines(profile.city) : [];

  useEffect(() => {
    if (bootState !== "ready" || !profile || !token || !cuisineAvailable) {
      if (bootState === "ready" && !cuisineAvailable) {
        setRestaurants([]);
        setTotal(0);
        setHint(null);
        setResultsError(null);
        setResultsLoading(false);
      }
      return;
    }
    const controller = new AbortController();
    setResultsLoading(true);
    setResultsError(null);
    setRestaurants(null);
    setTotal(0);
    setHint(null);

    const params = new URLSearchParams({
      city: profile.city,
      limit: "50",
    });
    if (activeCuisine !== "All") params.set("cuisine", activeCuisine);
    if (activeQuery.trim()) params.set("query", activeQuery.trim());
    if (vegOnly) params.set("veg", "true");

    apiJson<RestaurantSearchResponse>(`/api/restaurants?${params.toString()}`, {
      token,
      signal: controller.signal,
    })
      .then((response) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        const list = Array.isArray(response.restaurants) ? response.restaurants : [];
        setRestaurants(list);
        setTotal(typeof response.total === "number" ? response.total : list.length);
        setHint(response.hint ?? null);
      })
      .catch((caught) => {
        if (controller.signal.aborted || isAbortError(caught) || !mountedRef.current) return;
        if (isAuthError(caught)) {
          clearAuth();
          router.replace("/?expired=1");
          return;
        }
        setRestaurants(null);
        setResultsError(friendlyError(caught, "Could not load Home results. Please try again."));
      })
      .finally(() => {
        if (!controller.signal.aborted && mountedRef.current) setResultsLoading(false);
      });

    return () => controller.abort();
  }, [activeCuisine, activeQuery, bootState, cuisineAvailable, profile, reloadKey, router, token, vegOnly]);

  function handleSelectCuisine(cuisine: Cuisine | "All") {
    setActiveCuisine(cuisine);
    setActiveQuery("");
    setOpenRestaurant(null);
    setMenu(null);
    setMenuError(null);
    if (cuisine === "All") clearIntent();
    else saveIntent({ kind: "cuisine", cuisine });
  }

  function handlePickDish(dish: HeroDishChoice) {
    setActiveCuisine(dish.cuisine);
    setActiveQuery(dish.name);
    setOpenRestaurant(null);
    setMenu(null);
    setMenuError(null);
    saveIntent({ kind: "dish", dishName: dish.name, cuisine: dish.cuisine });
  }

  function openChatWithDraft(message?: string) {
    if (message) saveChatDraft(message);
    router.push("/chat");
  }

  async function viewMenu(restaurant: RestaurantResult) {
    if (!token) return;
    const requestId = menuRequestRef.current + 1;
    menuRequestRef.current = requestId;
    setOpenRestaurant(restaurant);
    setMenu(null);
    setMenuError(null);
    setMenuLoading(true);
    try {
      const result = await apiJson<MenuResult>(
        `/api/restaurants/${encodeURIComponent(restaurant.id)}/menu`,
        { token },
      );
      if (!mountedRef.current || menuRequestRef.current !== requestId) return;
      setMenu(result);
    } catch (caught) {
      if (!mountedRef.current || menuRequestRef.current !== requestId) return;
      if (isAuthError(caught)) {
        clearAuth();
        router.replace("/?expired=1");
        return;
      }
      setMenuError(friendlyError(caught, "Could not load this menu. Please try again."));
    } finally {
      if (mountedRef.current && menuRequestRef.current === requestId) setMenuLoading(false);
    }
  }

  if (bootState === "error") {
    const stored = loadAuth();
    return (
      <main className="chat-splash" id="main-content">
        <div className="splash-card">
          <Brand href={null} />
          <h1 className="splash-title">Could not open Home</h1>
          <p className="splash-copy" role="alert">
            {bootError}
          </p>
          <div className="splash-actions">
            {stored ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void loadHome(stored)}
              >
                Try again
              </button>
            ) : null}
            <Link href="/" className="btn btn-ghost">
              Landing
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (bootState !== "ready" || !profile) {
    return <HomeSkeleton />;
  }

  const isGuest = !profile.email || profile.email.endsWith("@eval.twiggy.local");
  const displayName = profile.name?.trim() || "Guest";
  const allergens = profile.allergens ?? [];
  const cartCount = cartItemCount(cart);
  const filterTitle =
    activeCuisine === "All" ? `All kitchens in ${profile.city}` : `${activeCuisine} in ${profile.city}`;

  return (
    <div className="home-shell" data-hydrated="true">
      <header className="topbar home-topbar">
        <div className="topbar-left">
          <Brand href="/home" />
          <span className="topbar-note">{isGuest ? "Guest" : "Signed in"}</span>
        </div>
        <div className="topbar-actions">
          <Link
            href="/chat"
            className="cart-btn home-cart-link"
            aria-label={`Open chat and cart, ${cartCount} item${cartCount === 1 ? "" : "s"}`}
            title="Open chat and cart"
          >
            <CartIcon width={21} height={21} />
            <span className="cart-badge" aria-hidden="true">
              {cartCount}
            </span>
          </Link>
          <Link href="/how-it-works" className="btn btn-secondary btn-compact">
            How it works
          </Link>
          <Link href="/profile" className="btn btn-secondary btn-compact profile-top-link">
            Profile
          </Link>
        </div>
      </header>

      <main className="home-main" id="main-content">
        <section className="home-hero-card" aria-labelledby="home-title">
          <div className="home-hero-copy">
            <p className="eyebrow">Your Home</p>
            <h1 id="home-title">Namaste, {displayName}</h1>
            <p className="home-hero-meta">
              {profile.city} · {dietLabel(profile.diet)}
            </p>
            <div className="home-pref-row">
              <span className="home-pref-label">Allergens</span>
              {allergens.length === 0 ? (
                <span className="mini-chip">None</span>
              ) : (
                <span className="mini-chips">
                  {allergens.map((item) => (
                    <span className="mini-chip" key={item}>
                      {allergenLabel(item)}
                    </span>
                  ))}
                </span>
              )}
              <Link href="/profile" className="home-edit-link">
                Edit profile
              </Link>
            </div>
            <EffectsToggle className="effects-toggle-home" />
          </div>
          <div className="home-hero-actions">
            <button
              type="button"
              className="btn btn-primary home-ask-btn"
              onClick={() => openChatWithDraft()}
            >
              Ask Genie
              <ArrowRightIcon width={18} height={18} />
            </button>
            <p>
              Chat to order or track — or browse real menus below. No LLM calls while browsing.
            </p>
          </div>
        </section>

        <section className="home-discovery" aria-labelledby="home-discovery-title">
          <div className="home-discovery-grid">
            <div className="home-discovery-main">
              <div className="home-section-head">
                <div>
                  <p className="eyebrow">Browse without the chat</p>
                  <h2 id="home-discovery-title">What are you craving?</h2>
                </div>
              </div>
              <CuisineChips
                selected={activeCuisine}
                onSelect={handleSelectCuisine}
                city={profile.city}
                ariaLabel="Filter Home by cuisine"
              />
              <HeroPhotoCards onPick={handlePickDish} activeDish={activeQuery || null} />
            </div>
            {token ? (
              <PicksRail
                token={token}
                profile={profile}
                onOpenDish={(dish) => openChatWithDraft(`Add ${dish.name} (${dish.id})`)}
              />
            ) : null}
          </div>
        </section>

        <section className="home-filter-bar" aria-label="Active filters">
          <div className="home-active-filter">
            <span className="home-filter-label">Showing</span>
            <strong>{activeCuisine === "All" ? "All cuisines" : activeCuisine}</strong>
            {activeQuery ? (
              <>
                <span className="home-filter-sep" aria-hidden="true">
                  ·
                </span>
                <span className="home-query-chip">
                  Dish: {activeQuery}
                  <button
                    type="button"
                    className="home-chip-clear"
                    onClick={() => setActiveQuery("")}
                    aria-label={`Clear dish search ${activeQuery}`}
                  >
                    ×
                  </button>
                </span>
              </>
            ) : null}
            <button
              type="button"
              className="home-reset-btn"
              onClick={() => handleSelectCuisine("All")}
            >
              Reset
            </button>
          </div>
          <button
            type="button"
            className={`home-veg-toggle${vegOnly ? " is-on" : ""}`}
            aria-pressed={vegOnly}
            onClick={() => setVegOnly((current) => !current)}
          >
            Veg only
          </button>
        </section>

        {!cuisineAvailable && activeCuisine !== "All" ? (
          <section className="home-unavailable" role="status" aria-live="polite">
            <p className="eyebrow">Not in {profile.city}</p>
            <h2>
              {activeCuisine} isn&apos;t available in {profile.city} right now.
            </h2>
            <p>
              Yahan {activeCuisine} nahi milti — and we never show another city&apos;s kitchens.
              Here&apos;s what {profile.city} has:
            </p>
            <div className="home-available-chips">
              {availableCuisines.map((cuisine) => (
                <button
                  key={cuisine}
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => handleSelectCuisine(cuisine)}
                >
                  <span aria-hidden="true">{CUISINE_EMOJI[cuisine]}</span> {cuisine}
                </button>
              ))}
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => handleSelectCuisine("All")}
              >
                Show all cuisines
              </button>
            </div>
          </section>
        ) : (
          <section className="home-results" aria-labelledby="home-results-title">
            <div className="home-section-head">
              <div>
                <p className="eyebrow">Profile-aware menus</p>
                <h2 id="home-results-title">{filterTitle}</h2>
              </div>
              <span className="home-results-count" role="status" aria-live="polite">
                {resultsLoading ? "Loading..." : `${total} kitchen${total === 1 ? "" : "s"}`}
              </span>
            </div>

            {resultsError ? (
              <div className="form-error home-error" role="alert">
                <span>{resultsError}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => setReloadKey((value) => value + 1)}
                >
                  Try again
                </button>
              </div>
            ) : null}

            {resultsLoading ? (
              <div className="home-grid home-grid-loading" aria-hidden="true">
                <div className="skeleton-block skeleton-tile" style={{ height: 280 }} />
                <div className="skeleton-block skeleton-tile" style={{ height: 280 }} />
                <div className="skeleton-block skeleton-tile" style={{ height: 280 }} />
              </div>
            ) : restaurants && restaurants.length > 0 ? (
              <div className="restaurant-grid home-grid">
                {restaurants.map((restaurant) => (
                  <RestaurantCard
                    key={restaurant.id}
                    restaurant={restaurant}
                    onSendMessage={openChatWithDraft}
                    onViewMenu={() => void viewMenu(restaurant)}
                  />
                ))}
              </div>
            ) : !resultsError ? (
              <div className="home-empty" role="status">
                <h3>No kitchens match this filter.</h3>
                <p>{hint || `Try another cuisine or reset filters to see all of ${profile.city}.`}</p>
                <div className="home-available-chips">
                  {availableCuisines.map((cuisine) => (
                    <button
                      key={cuisine}
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => handleSelectCuisine(cuisine)}
                    >
                      <span aria-hidden="true">{CUISINE_EMOJI[cuisine]}</span> {cuisine}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => handleSelectCuisine("All")}
                  >
                    Show all cuisines
                  </button>
                </div>
              </div>
            ) : null}

            {hint && restaurants && restaurants.length > 0 ? (
              <p className="shelf-hint home-hint">{hint}</p>
            ) : null}
          </section>
        )}

        {openRestaurant ? (
          <section className="home-menu-section" id="home-menu" aria-labelledby="home-menu-title">
            <div className="home-menu-head">
              <div>
                <p className="eyebrow">Menu</p>
                <h2 id="home-menu-title">{openRestaurant.name}</h2>
                <p className="home-menu-meta">
                  {[openRestaurant.cuisine, openRestaurant.city].filter(Boolean).join(" · ")}
                  {openRestaurant.is_open === false ? " · Closed right now" : ""}
                </p>
              </div>
              <div className="home-menu-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-small"
                  onClick={() =>
                    openChatWithDraft(
                      `Show me the menu for ${openRestaurant.name} (${openRestaurant.id})`,
                    )
                  }
                >
                  Order with Genie
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => {
                    menuRequestRef.current += 1;
                    setOpenRestaurant(null);
                    setMenu(null);
                    setMenuError(null);
                    setMenuLoading(false);
                  }}
                >
                  Close menu
                </button>
              </div>
            </div>

            {menuLoading ? (
              <div className="home-grid home-grid-loading" aria-hidden="true">
                <div className="skeleton-block skeleton-tile" style={{ height: 240 }} />
                <div className="skeleton-block skeleton-tile" style={{ height: 240 }} />
                <div className="skeleton-block skeleton-tile" style={{ height: 240 }} />
              </div>
            ) : menuError ? (
              <div className="form-error home-error" role="alert">
                <span>{menuError}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => void viewMenu(openRestaurant)}
                >
                  Try again
                </button>
              </div>
            ) : menu && menu.dishes.length > 0 ? (
              <div className="dish-grid home-dish-grid">
                {menu.dishes.map((dish) => (
                  <DishCard
                    key={dish.id}
                    dish={dish}
                    cuisine={menu.restaurant?.cuisine}
                    onSendMessage={openChatWithDraft}
                    actionLabel="Order with Genie"
                  />
                ))}
              </div>
            ) : (
              <p className="home-empty-copy">No dishes returned for this menu.</p>
            )}
          </section>
        ) : null}
      </main>
    </div>
  );
}
