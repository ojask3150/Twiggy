import { isActiveOrderStatus } from "./sessionReducer";
import type { OrderStatus } from "./types";

export interface QuickReply {
  id: string;
  label: string;
  message: string;
  tone?: "primary" | "secondary";
}

export interface QuickReplyState {
  pendingConfirmation: boolean;
  orderStatus?: OrderStatus | null;
  cartCount: number;
}

export function buildQuickReplies({
  pendingConfirmation,
  orderStatus = null,
  cartCount,
}: QuickReplyState): QuickReply[] {
  if (pendingConfirmation) {
    return [
      { id: "confirm-yes", label: "Yes, place order", message: "yes", tone: "primary" },
      { id: "confirm-no", label: "No, not yet", message: "no" },
    ];
  }
  if (orderStatus && isActiveOrderStatus(orderStatus)) {
    return [
      { id: "track", label: "Track my order", message: "Track my order", tone: "primary" },
      { id: "where", label: "Where is my order?", message: "Where is my order?" },
    ];
  }
  if (orderStatus === "DELIVERED") {
    return [
      { id: "again", label: "Order again", message: "Something spicy and veg under ₹300", tone: "primary" },
      { id: "sweet", label: "Something sweet", message: "Something sweet under ₹200" },
    ];
  }
  if (orderStatus === "CANCELLED") {
    return [
      { id: "else", label: "Order something else", message: "Something spicy and veg under ₹300", tone: "primary" },
    ];
  }
  if (cartCount > 0) {
    return [
      { id: "two", label: "Make it two", message: "Make it two", tone: "primary" },
      { id: "dessert", label: "Add a dessert", message: "Add a dessert to my cart" },
    ];
  }
  return [
    { id: "spicy", label: "Something spicy and veg", message: "Something spicy and veg under ₹300", tone: "primary" },
    { id: "biryani", label: "Biryani for one", message: "Biryani for one, no peanuts" },
    { id: "light", label: "Light dinner in 30 min", message: "A light dinner under 30 minutes" },
  ];
}
