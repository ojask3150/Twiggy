export type Diet = "jain" | "veg" | "eggetarian" | "nonveg";

export type Allergen =
  | "dairy"
  | "egg"
  | "gluten"
  | "peanut"
  | "shellfish"
  | "soy"
  | "tree_nut";

export type City = "Bengaluru" | "Chennai" | "Delhi" | "Hyderabad" | "Mumbai" | "Pune";

export interface Profile {
  id: number;
  email: string | null;
  name: string | null;
  diet: Diet;
  allergens: Allergen[];
  city: City | string;
  budget: number | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
}

export interface EvalTokenRequest {
  diet: Diet;
  allergens: Allergen[];
  city: City;
  budget?: number;
}

export interface EvalTokenResponse {
  token: string;
}

export interface AuthResponse {
  token: string;
  user?: Profile;
}

export interface RestaurantSummary {
  id?: string;
  name?: string;
  city?: string;
  cuisine?: string;
  is_open?: boolean;
}

export interface CartItem {
  dish_id: string;
  name: string;
  qty: number;
  price: number;
  line_total: number;
  veg_type?: string;
  spice_level?: number;
  allergens?: string[];
}

export interface CartViolation {
  code?: string;
  dish_id?: string;
  reason?: string;
  message?: string;
}

export interface Cart {
  items: CartItem[];
  total: number;
  restaurant?: RestaurantSummary | null;
  violations?: CartViolation[];
  empty?: boolean;
  over_budget?: boolean;
  budget?: number | null;
  address?: string | null;
}

export interface ConfirmationItem {
  dish_id?: string;
  name: string;
  qty: number;
  price?: number;
  line_total?: number;
}

export interface ConfirmationRequest {
  confirmation_id?: string | null;
  expires_at?: string | null;
  restaurant?: RestaurantSummary | null;
  items?: ConfirmationItem[];
  total?: number | null;
  eta_minutes?: number | null;
  delivery_address?: string | null;
  requires_high_value_ack?: boolean;
  over_budget?: boolean;
  budget?: number | null;
  question?: string | null;
  stage?: "confirm" | "high_value_ack" | "over_budget_ack" | "confirmed" | string | null;
}

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface OrderTimelineEntry {
  status: OrderStatus;
  at: string;
}

export interface OrderItem {
  dish_id?: string;
  name: string;
  qty: number;
}

export interface OrderUpdate {
  order_id: string;
  status: OrderStatus;
  previous_status?: OrderStatus | null;
  eta_minutes?: number | null;
  eta_remaining_minutes?: number | null;
  timeline?: OrderTimelineEntry[];
  items?: OrderItem[];
  total?: number | null;
  cancellable?: boolean;
}

export interface OrderTrackerState {
  order_id: string;
  status: OrderStatus | null;
  previous_status?: OrderStatus | null;
  eta_minutes?: number | null;
  eta_remaining_minutes?: number | null;
  timeline: OrderTimelineEntry[];
  items: OrderItem[];
  total?: number | null;
  cancellable: boolean;
  /**
   * True when the last order was restored from the session snapshot but no
   * replayed order_update events were available (for example after a backend
   * restart). The card then offers a normal "Track my order" chat action.
   */
  needsTrack?: boolean;
  updatedAt?: string | null;
}

export interface AgentEventBase {
  type: string;
  seq?: number;
  ts?: string;
}

export interface TokenEvent extends AgentEventBase {
  type: "token";
  message_id?: string;
  delta: string;
  done?: boolean;
}

export interface ToolCallEvent extends AgentEventBase {
  type: "tool_call";
  call_id: string;
  tool: string;
  arguments?: Record<string, unknown>;
  status?: string;
}

export interface ToolResultEvent extends AgentEventBase {
  type: "tool_result";
  call_id: string;
  tool: string;
  ok: boolean;
  latency_ms?: number;
  result?: unknown;
  error?: { code?: string; message?: string; hint?: string | null } | null;
}

export interface CartUpdateEvent extends AgentEventBase {
  type: "cart_update";
  cart: Cart;
}

export interface ConfirmationRequestEvent extends AgentEventBase, ConfirmationRequest {
  type: "confirmation_request";
}

export interface OrderUpdateEvent extends AgentEventBase, OrderUpdate {
  type: "order_update";
}

export interface AgentErrorEvent extends AgentEventBase {
  type: "error";
  code?: string;
  message?: string;
  hint?: string | null;
}

export interface UnknownAgentEvent extends AgentEventBase {
  type: string;
  [key: string]: unknown;
}

export type AgentEvent =
  | TokenEvent
  | ToolCallEvent
  | ToolResultEvent
  | CartUpdateEvent
  | ConfirmationRequestEvent
  | OrderUpdateEvent
  | AgentErrorEvent
  | UnknownAgentEvent;

export interface DishResult {
  id: string;
  name: string;
  price: number;
  spice_level?: number;
  veg_type?: string;
  allergens?: string[];
  prep_minutes?: number;
  eta_minutes?: number;
  rating?: number;
  jain_friendly?: boolean;
  available?: boolean;
  blocked?: boolean;
  blocked_reason?: string | null;
  blocked_code?: string | null;
  restaurant_id?: string;
}

export interface RestaurantResult {
  id: string;
  name: string;
  city?: string;
  cuisine?: string;
  rating?: number;
  open_hours?: string;
  is_open?: boolean;
  price_band?: number;
  eta_minutes?: number;
  distance_km?: number;
  matching_dishes_count?: number;
  out_of_area?: boolean;
  sample_matching_dishes?: DishResult[];
}

export interface RestaurantSearchResponse {
  restaurants: RestaurantResult[];
  total: number;
  limit?: number;
  offset?: number;
  hint?: string | null;
}

export interface MenuResult {
  restaurant?: RestaurantResult | null;
  dishes: DishResult[];
  count?: number;
}

export interface TurnResults {
  restaurants?: RestaurantResult[];
  restaurantsTotal?: number;
  restaurantsHint?: string | null;
  menu?: MenuResult | null;
}

export interface ConfirmationCardState extends ConfirmationRequest {
  cardId: string;
  resolved?: boolean;
  responseLabel?: string | null;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status?: "streaming" | "done" | "error";
  error?: string;
  errorCode?: string;
  activity?: string;
  trace?: ToolTraceEntry[];
  results?: TurnResults;
  confirmation?: ConfirmationCardState;
  order?: OrderTrackerState;
  createdAt?: number;
}

export interface ToolTraceEntry {
  callId: string;
  tool: string;
  arguments?: Record<string, unknown>;
  status: "running" | "done" | "error";
  ok?: boolean;
  result?: unknown;
  error?: { code?: string; message?: string; hint?: string | null } | null;
  latencyMs?: number;
}

export interface SessionSnapshot {
  session_id: string;
  cart: Cart | Record<string, never> | null;
  pending_preview: ConfirmationRequest | null;
  history_summary?: string;
  history: Array<{ turn?: number; role: "user" | "assistant" | string; content: string }>;
  last_order_id: string | null;
  turn?: number;
  interrupted?: boolean;
  last_event_seq: number;
}
