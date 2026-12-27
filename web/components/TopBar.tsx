"use client";

import Link from "next/link";
import { Brand } from "@/components/Brand";
import { EffectsToggle } from "@/components/EffectsToggle";
import { CartIcon, HelpIcon, RefreshIcon, UserIcon } from "@/components/Icons";
import type { Profile } from "@/lib/types";

interface TopBarProps {
  profile: Profile;
  cartCount: number;
  onCartClick: () => void;
  onNewChat: () => void;
  onExit: () => void;
}

export function TopBar({ profile, cartCount, onCartClick, onNewChat, onExit }: TopBarProps) {
  const tableName = profile.name?.trim() || "Guest table";

  return (
    <header className="topbar">
      <div className="topbar-left">
        <Brand href="/home" />
        <span className="topbar-note">{tableName}</span>
      </div>
      <div className="topbar-actions">
        <EffectsToggle className="effects-toggle-top" />
        <button
          type="button"
          className="cart-btn"
          onClick={onCartClick}
          aria-label={`Open cart, ${cartCount} item${cartCount === 1 ? "" : "s"}`}
          aria-controls="side-panel"
          title="Cart"
        >
          <CartIcon width={21} height={21} />
          <span className="cart-btn-label">Cart</span>
          <span className="cart-badge" aria-hidden="true">
            {cartCount}
          </span>
        </button>
        <Link
          href="/how-it-works"
          className="btn btn-secondary btn-compact"
          title="How Genie works"
          aria-label="How Genie works"
        >
          <HelpIcon width={18} height={18} />
          <span className="btn-label">How</span>
        </Link>
        <Link
          href="/profile"
          className="btn btn-secondary btn-compact profile-top-link"
          title="Edit profile"
          aria-label="Edit profile"
        >
          <UserIcon width={18} height={18} />
          <span className="btn-label">Profile</span>
        </Link>
        <button
          type="button"
          className="btn btn-secondary btn-compact"
          onClick={onNewChat}
          title="Start a fresh conversation"
          aria-label="Start a new chat"
        >
          <RefreshIcon width={18} height={18} />
          <span className="btn-label">New chat</span>
        </button>
        <button type="button" className="btn btn-ghost btn-compact" onClick={onExit}>
          Exit
        </button>
      </div>
    </header>
  );
}
