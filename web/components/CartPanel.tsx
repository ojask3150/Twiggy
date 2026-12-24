import { DishImage } from "@/components/DishImage";
import { CartIcon } from "@/components/Icons";
import { formatInr } from "@/lib/format";
import { cartItemCount } from "@/lib/turnState";
import type { Cart } from "@/lib/types";

interface CartPanelProps {
  cart: Cart | null;
}

export function CartPanel({ cart }: CartPanelProps) {
  const items = cart?.items ?? [];
  const count = cartItemCount(cart);
  const empty = items.length === 0;
  const restaurant = cart?.restaurant ?? null;
  const violations = cart?.violations ?? [];

  return (
    <section className="side-card cart-panel" id="cart-panel" aria-labelledby="cart-title">
      <div className="cart-head">
        <div>
          <p className="eyebrow">Order desk</p>
          <h2 id="cart-title" tabIndex={-1}>
            Your cart
          </h2>
        </div>
        <span className="cart-count-pill" aria-label={`${count} items in cart`}>
          {count}
        </span>
      </div>

      {empty ? (
        <div className="cart-empty">
          <span className="cart-empty-icon" aria-hidden="true">
            <CartIcon width={24} height={24} />
          </span>
          <p className="cart-empty-title">Nothing here yet.</p>
          <p className="cart-empty-copy">
            Ask Genie for something good — kuch tasty add karo and it will land here.
          </p>
        </div>
      ) : (
        <>
          {restaurant?.name ? (
            <div className="cart-restaurant">
              <div>
                <span className="cart-restaurant-name">{restaurant.name}</span>
                <span className="cart-restaurant-meta">
                  {[restaurant.cuisine, restaurant.city].filter(Boolean).join(" · ")}
                </span>
              </div>
              {restaurant.is_open === false ? (
                <span className="flag flag-warn">Closed</span>
              ) : null}
            </div>
          ) : null}

          <ul className="cart-items" aria-label="Cart items">
            {items.map((item) => (
              <li className="cart-item" key={item.dish_id}>
                <DishImage
                  name={item.name}
                  cuisine={restaurant?.cuisine}
                  className="cart-item-image"
                />
                <div className="cart-item-copy">
                  <span className="cart-item-name">{item.name}</span>
                  <span className="cart-item-meta">
                    {item.qty} × {formatInr(item.price)}
                  </span>
                </div>
                <span className="cart-item-total">{formatInr(item.line_total)}</span>
              </li>
            ))}
          </ul>

          <div className="cart-total-row">
            <span>Total</span>
            <strong>{formatInr(cart?.total ?? 0)}</strong>
          </div>

          <div className="cart-flags">
            {cart?.over_budget ? (
              <span className="flag flag-warn">
                Over budget{cart.budget != null ? ` · ${formatInr(cart.budget)}` : ""}
              </span>
            ) : cart?.budget != null ? (
              <span className="flag flag-ok">Within budget · {formatInr(cart.budget)}</span>
            ) : (
              <span className="flag">No budget cap</span>
            )}
          </div>

          {violations.length > 0 ? (
            <div className="cart-violations" role="alert">
              <strong>Check before ordering</strong>
              <ul>
                {violations.map((violation, index) => (
                  <li key={`${violation.code ?? "issue"}-${violation.dish_id ?? index}`}>
                    {violation.reason || violation.message || violation.code || "Cart issue"}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
