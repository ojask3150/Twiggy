"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Brand } from "@/components/Brand";
import { Composer } from "@/components/Composer";
import { WorkspaceSkeleton } from "@/components/LoadingSkeleton";
import { MessageList } from "@/components/MessageList";
import { SafetyToast } from "@/components/SafetyToast";
import { SidePanel } from "@/components/SidePanel";
import { TopBar } from "@/components/TopBar";
import { streamChat, reconnectStream } from "@/lib/agentStream";
import { apiJson, ApiError, isAbortError } from "@/lib/api";
import { nodeForLiveEvent, type GraphNodeId } from "@/lib/graph";
import { takeChatDraft } from "@/lib/intent";
import { friendlyError, isAuthError } from "@/lib/messages";
import { recordOrderUpdate } from "@/lib/orderHistory";
import { buildQuickReplies } from "@/lib/quickReplies";
import { safetyEntryFromToolError, type SafetyLogEntry } from "@/lib/safety";
import {
  createSessionState,
  isActiveOrderStatus,
  normalizeCart,
  sessionReducer,
  type SessionState,
} from "@/lib/sessionReducer";
import { clearAuth, loadAuth, newSessionId, saveAuth, type StoredAuth } from "@/lib/storage";
import { cartItemCount } from "@/lib/turnState";
import type {
  AgentEvent,
  Cart,
  OrderStatus,
  OrderUpdateEvent,
  Profile,
  SessionSnapshot,
  TokenEvent,
  ToolResultEvent,
} from "@/lib/types";

const EMPTY_SESSION: SessionState = {
  messages: [],
  cart: null,
  orders: [],
  lastSeq: 0,
  seenSeqs: [],
};

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export function ChatWorkspace() {
  const router = useRouter();
  const [auth, setAuth] = useState<StoredAuth | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [bootState, setBootState] = useState<"loading" | "ready" | "error">("loading");
  const [bootError, setBootError] = useState<string | null>(null);
  const [session, dispatch] = useReducer(sessionReducer, EMPTY_SESSION);
  const [isStreaming, setIsStreaming] = useState(false);
  const [slow, setSlow] = useState(false);
  const [restored, setRestored] = useState(false);
  const [speechReply, setSpeechReply] = useState<{ id: string; text: string } | null>(null);
  const [chatDraft, setChatDraft] = useState<string | null>(null);
  const [safetyLog, setSafetyLog] = useState<SafetyLogEntry[]>([]);
  const [shieldToast, setShieldToast] = useState<SafetyLogEntry | null>(null);
  const [liveNode, setLiveNode] = useState<GraphNodeId>("router");
  const [liveVisited, setLiveVisited] = useState<GraphNodeId[]>(["router"]);
  const [sideOpen, setSideOpen] = useState(false);

  const messages = session.messages;
  const cart = session.cart;
  const pendingConfirmation = messages.some(
    (message) => Boolean(message.confirmation && !message.confirmation.resolved),
  );
  const latestOrder = session.orders.length ? session.orders[session.orders.length - 1] : null;
  const activeOrder = [...session.orders].reverse().find((order) => isActiveOrderStatus(order.status));
  const quickReplies = buildQuickReplies({
    pendingConfirmation,
    orderStatus: activeOrder?.status ?? latestOrder?.status ?? null,
    cartCount: cartItemCount(cart),
  });

  const abortRef = useRef<AbortController | null>(null);
  const followAbortRef = useRef<AbortController | null>(null);
  const slowTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const streamingRef = useRef(false);
  const idRef = useRef(0);
  const confirmationSeqRef = useRef(0);
  const cursorRef = useRef(0);
  const orderStatusRef = useRef<Map<string, OrderStatus>>(new Map());
  const liveNodeRef = useRef<GraphNodeId>("router");

  const makeId = useCallback((prefix: string) => {
    idRef.current += 1;
    return `${prefix}-${Date.now()}-${idRef.current}`;
  }, []);

  const clearSlowTimer = useCallback(() => {
    if (slowTimerRef.current !== null) {
      window.clearTimeout(slowTimerRef.current);
      slowTimerRef.current = null;
    }
  }, []);

  const markAwake = useCallback(() => {
    clearSlowTimer();
    setSlow(false);
  }, [clearSlowTimer]);

  const handleAuthExpired = useCallback(() => {
    clearAuth();
    router.replace("/?expired=1");
  }, [router]);

  /**
   * Follows the server session event log for order updates (restore replay and
   * live tracking after a turn). Tools never execute on this GET stream.
   */
  const startOrderStream = useCallback(
    (token: string, sessionId: string, fromSeq: number) => {
      followAbortRef.current?.abort();
      const controller = new AbortController();
      followAbortRef.current = controller;
      let seq = Math.max(0, fromSeq);
      let attempts = 0;

      void (async () => {
        while (!controller.signal.aborted && mountedRef.current) {
          try {
            await reconnectStream({
              token,
              sessionId,
              lastEventId: seq,
              signal: controller.signal,
              onEvent: (event: AgentEvent) => {
                if (!mountedRef.current || controller.signal.aborted) return;
                const eventSeq =
                  typeof event.seq === "number" && Number.isFinite(event.seq) ? event.seq : null;
                if (eventSeq !== null) {
                  seq = Math.max(seq, eventSeq);
                  cursorRef.current = Math.max(cursorRef.current, eventSeq);
                }
                if (event.type === "order_update") {
                  const orderEvent = event as OrderUpdateEvent;
                  recordOrderUpdate(orderEvent);
                  orderStatusRef.current.set(orderEvent.order_id, orderEvent.status);
                  dispatch({ type: "event", event, assistantId: null, mode: "order-only" });
                }
              },
            });
          } catch (caught) {
            if (!mountedRef.current || controller.signal.aborted || isAbortError(caught)) return;
            if (isAuthError(caught)) {
              handleAuthExpired();
              return;
            }
            // Network hiccup: retry below if an order is still active.
          }
          if (controller.signal.aborted || !mountedRef.current) return;
          const hasActive = Array.from(orderStatusRef.current.values()).some(
            isActiveOrderStatus,
          );
          if (!hasActive) break;
          attempts += 1;
          if (attempts > 4) break;
          await delay(600 * attempts, controller.signal);
        }
      })().finally(() => {
        if (followAbortRef.current === controller) followAbortRef.current = null;
      });
    },
    [handleAuthExpired],
  );

  const loadWorkspace = useCallback(
    async (stored: StoredAuth) => {
      setBootState("loading");
      setBootError(null);
      const draft = takeChatDraft();
      if (draft) setChatDraft(draft);
      try {
        const [nextProfile, snapshot, liveCart] = await Promise.all([
          apiJson<Profile>("/api/profile", { token: stored.token }),
          apiJson<SessionSnapshot>(
            `/api/agent/sessions/${encodeURIComponent(stored.sessionId)}`,
            { token: stored.token },
          ),
          apiJson<Cart>("/api/cart", { token: stored.token }).catch(() => null),
        ]);
        if (!mountedRef.current) return;
        setAuth(stored);
        setProfile(nextProfile);
        const cartOverride = normalizeCart(liveCart);
        const nextState = createSessionState(snapshot, cartOverride ?? undefined);
        dispatch({ type: "hydrate", state: nextState });
        cursorRef.current = nextState.lastSeq;
        orderStatusRef.current = new Map();
        for (const order of nextState.orders) {
          if (order.status) orderStatusRef.current.set(order.order_id, order.status);
        }
        setRestored(
          nextState.messages.length > 0 ||
            Boolean(snapshot.pending_preview) ||
            Boolean(snapshot.last_order_id),
        );
        setBootState("ready");
        if (snapshot.last_order_id && snapshot.last_event_seq > 0) {
          startOrderStream(stored.token, stored.sessionId, 0);
        }
      } catch (caught) {
        if (!mountedRef.current) return;
        if (isAuthError(caught)) {
          handleAuthExpired();
          return;
        }
        setAuth(stored);
        setBootError(friendlyError(caught, "Could not reach Genie. Please try again."));
        setBootState("error");
      }
    },
    [handleAuthExpired, startOrderStream],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      followAbortRef.current?.abort();
      if (slowTimerRef.current !== null) window.clearTimeout(slowTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const stored = loadAuth();
    if (!stored) {
      router.replace("/");
      return;
    }
    void loadWorkspace(stored);
  }, [loadWorkspace, router]);

  function stopFollowStream() {
    followAbortRef.current?.abort();
    followAbortRef.current = null;
  }

  function pushSafetyEntry(entry: SafetyLogEntry) {
    setSafetyLog((previous) => [entry, ...previous].slice(0, 20));
    setShieldToast(entry);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      if (mountedRef.current) setShieldToast(null);
    }, 4500);
  }

  function updateLiveGraph(event: AgentEvent) {
    const next = nodeForLiveEvent(event, liveNodeRef.current);
    liveNodeRef.current = next;
    setLiveNode(next);
    setLiveVisited((previous) => (previous.includes(next) ? previous : [...previous, next]));
  }

  function sendMessage(text: string, retry = false, responseCardId?: string) {
    const currentAuth = auth;
    if (!currentAuth || streamingRef.current) return;
    const userText = text.trim();
    if (!userText) return;

    // A new turn owns the session event log; stop any tracking follower first.
    stopFollowStream();
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // Speech cancellation is best-effort.
    }
    setSpeechReply(null);
    liveNodeRef.current = "router";
    setLiveNode("router");
    setLiveVisited(["router"]);

    const assistantId = makeId("assistant");
    const userId = makeId("user");
    dispatch({ type: "startTurn", userText, userId, assistantId, responseCardId, retry });

    streamingRef.current = true;
    setIsStreaming(true);
    setSlow(false);
    clearSlowTimer();
    slowTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setSlow(true);
    }, 2500);

    const controller = new AbortController();
    abortRef.current = controller;
    const isCurrent = () => abortRef.current === controller;
    const doneRef = { current: false };
    const openedRef = { current: false };
    let providerErrorCode: string | undefined;
    let turnReplyText = "";
    let hadError = false;

    const handleEvent = (event: AgentEvent) => {
      if (!mountedRef.current || !isCurrent()) return;
      markAwake();
      const eventSeq =
        typeof event.seq === "number" && Number.isFinite(event.seq) ? event.seq : null;
      if (eventSeq !== null) {
        cursorRef.current = Math.max(cursorRef.current, eventSeq);
      }
      if (event.type === "token") {
        const tokenEvent = event as TokenEvent;
        if (typeof tokenEvent.delta === "string") turnReplyText += tokenEvent.delta;
        if (tokenEvent.done) doneRef.current = true;
      }
      if (event.type === "error") {
        const errorEvent = event as { code?: string };
        providerErrorCode = errorEvent.code;
        hadError = true;
      }
      if (event.type === "order_update") {
        const orderEvent = event as OrderUpdateEvent;
        recordOrderUpdate(orderEvent);
        orderStatusRef.current.set(orderEvent.order_id, orderEvent.status);
      }
      updateLiveGraph(event);
      if (event.type === "tool_result") {
        const resultEvent = event as ToolResultEvent;
        if (!resultEvent.ok) {
          const entry = safetyEntryFromToolError(resultEvent.tool, resultEvent.error);
          if (entry) pushSafetyEntry(entry);
        }
      }
      let confirmationCardId: string | undefined;
      if (event.type === "confirmation_request") {
        confirmationSeqRef.current += 1;
        confirmationCardId = `${assistantId}-confirm-${confirmationSeqRef.current}`;
      }
      dispatch({
        type: "event",
        event,
        assistantId,
        confirmationCardId,
        mode: "turn",
      });
    };

    const reconnectUntilDone = async () => {
      let attempts = 0;
      while (
        !doneRef.current &&
        attempts < 4 &&
        mountedRef.current &&
        isCurrent() &&
        !controller.signal.aborted
      ) {
        attempts += 1;
        try {
          await reconnectStream({
            token: currentAuth.token,
            sessionId: currentAuth.sessionId,
            lastEventId: cursorRef.current,
            signal: controller.signal,
            onOpen: () => {
              if (mountedRef.current && isCurrent()) markAwake();
            },
            onEvent: handleEvent,
          });
        } catch (caught) {
          if (!mountedRef.current || !isCurrent()) return;
          if (isAbortError(caught)) return;
          if (isAuthError(caught)) {
            handleAuthExpired();
            return;
          }
          // Retry with backoff; the GET stream only replays, so no tool reruns.
        }
        if (doneRef.current || controller.signal.aborted) return;
        await delay(400 * attempts, controller.signal);
      }
    };

    void (async () => {
      try {
        await streamChat({
          token: currentAuth.token,
          sessionId: currentAuth.sessionId,
          message: userText,
          signal: controller.signal,
          onOpen: () => {
            openedRef.current = true;
            if (mountedRef.current && isCurrent()) markAwake();
          },
          onEvent: handleEvent,
        });

        if (!mountedRef.current || !isCurrent()) return;
        if (!doneRef.current && openedRef.current) {
          await reconnectUntilDone();
        }
        if (!mountedRef.current || !isCurrent()) return;
        if (doneRef.current) {
          dispatch({ type: "finalize", assistantId, providerErrorCode });
          if (
            !hadError &&
            turnReplyText.trim() &&
            !turnReplyText.toLowerCase().includes("having trouble reaching the assistant service")
          ) {
            setSpeechReply({ id: assistantId, text: turnReplyText });
          }
        } else {
          dispatch({
            type: "streamError",
            assistantId,
            error: "The live connection dropped before Genie finished. Please try again.",
            code: "STREAM_ERROR",
          });
        }
      } catch (caught) {
        if (!mountedRef.current || !isCurrent()) return;
        if (isAbortError(caught)) return;
        if (isAuthError(caught)) {
          handleAuthExpired();
          return;
        }
        if (openedRef.current && !doneRef.current) {
          await reconnectUntilDone();
          if (!mountedRef.current || !isCurrent()) return;
          if (doneRef.current) {
            dispatch({ type: "finalize", assistantId, providerErrorCode });
            if (
              !hadError &&
              turnReplyText.trim() &&
              !turnReplyText.toLowerCase().includes("having trouble reaching the assistant service")
            ) {
              setSpeechReply({ id: assistantId, text: turnReplyText });
            }
          } else {
            dispatch({
              type: "streamError",
              assistantId,
              error: "The live connection dropped before Genie finished. Please try again.",
              code: "STREAM_ERROR",
            });
          }
        } else {
          const message = friendlyError(caught, "Genie could not reply. Please try again.");
          dispatch({
            type: "streamError",
            assistantId,
            error: message,
            code: caught instanceof ApiError ? caught.code : undefined,
          });
        }
      } finally {
        if (isCurrent()) {
          clearSlowTimer();
          abortRef.current = null;
          streamingRef.current = false;
          if (mountedRef.current) {
            setIsStreaming(false);
            setSlow(false);
            if (doneRef.current) {
              const hasActive = Array.from(orderStatusRef.current.values()).some(
                isActiveOrderStatus,
              );
              if (hasActive) {
                startOrderStream(currentAuth.token, currentAuth.sessionId, cursorRef.current);
              }
            }
          }
        }
      }
    })();
  }

  function handleRetry() {
    if (streamingRef.current) return;
    const lastUser = [...messages].reverse().find((message) => message.role === "user");
    if (lastUser) sendMessage(lastUser.content, true);
  }

  function handleConfirmResponse(text: "yes" | "no", cardId: string) {
    sendMessage(text, false, cardId);
  }

  function handleCartClick() {
    if (typeof window !== "undefined" && window.matchMedia("(min-width: 1280px)").matches) {
      const panel = document.getElementById("cart-panel");
      if (!panel) return;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      panel.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
      document.getElementById("cart-title")?.focus({ preventScroll: true });
      return;
    }
    setSideOpen(true);
  }

  async function handleNewChat() {
    const currentAuth = auth;
    if (!currentAuth) return;

    abortRef.current?.abort();
    abortRef.current = null;
    stopFollowStream();
    streamingRef.current = false;
    clearSlowTimer();
    setSlow(false);
    setIsStreaming(false);
    setSideOpen(false);
    confirmationSeqRef.current = 0;
    cursorRef.current = 0;
    orderStatusRef.current = new Map();
    setRestored(false);
    setChatDraft(null);
    setSafetyLog([]);
    setShieldToast(null);
    liveNodeRef.current = "router";
    setLiveNode("router");
    setLiveVisited(["router"]);

    const nextAuth: StoredAuth = { token: currentAuth.token, sessionId: newSessionId() };
    saveAuth(nextAuth);
    setAuth(nextAuth);
    dispatch({ type: "newChat" });

    try {
      await apiJson(`/api/agent/sessions/${encodeURIComponent(currentAuth.sessionId)}`, {
        method: "DELETE",
        token: currentAuth.token,
      });
    } catch {
      // The fresh local session still works even if the old one could not be reset.
    }
  }

  function handleExit() {
    abortRef.current?.abort();
    abortRef.current = null;
    stopFollowStream();
    streamingRef.current = false;
    clearSlowTimer();
    setSideOpen(false);
    clearAuth();
    router.replace("/");
  }

  if (bootState === "error" && auth) {
    return (
      <main className="chat-splash" id="main-content">
        <div className="splash-card">
          <Brand href={null} />
          <h1 className="splash-title">Could not reach Genie</h1>
          <p className="splash-copy" role="alert">
            {bootError}
          </p>
          <div className="splash-actions">
            <button type="button" className="btn btn-primary" onClick={() => void loadWorkspace(auth)}>
              Try again
            </button>
            <button type="button" className="btn btn-ghost" onClick={handleExit}>
              Exit
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (bootState !== "ready" || !auth || !profile) {
    return <WorkspaceSkeleton />;
  }

  return (
    <div className="chat-shell">
      <TopBar
        profile={profile}
        cartCount={cartItemCount(cart)}
        onCartClick={handleCartClick}
        onNewChat={() => void handleNewChat()}
        onExit={handleExit}
      />
      <SafetyToast entry={shieldToast} onDismiss={() => setShieldToast(null)} />
      {sideOpen ? (
        <button
          type="button"
          className="side-drawer-backdrop"
          onClick={() => setSideOpen(false)}
          aria-label="Close cart and profile"
        />
      ) : null}
      <main className="chat-layout" id="main-content">
        <section className="chat-panel" aria-labelledby="chat-title">
          <div className={`chat-head${messages.length > 0 ? " is-compact" : ""}`}>
            <div>
              <p className="eyebrow">Live chat</p>
              <h1 id="chat-title">What are you hungry for?</h1>
              <p className="chat-sub">
                Tell Genie a mood, dish or budget. It checks the details before suggesting.
              </p>
            </div>
            <div className="chat-head-badges">
              {restored ? <span className="restore-badge">Session restored</span> : null}
              <span className="chat-badge">
                <span className="live-dot" aria-hidden="true" />
                Live
              </span>
            </div>
          </div>
          <p className="sr-only" role="status">
            {isStreaming ? (slow ? "Waking up the server." : "Genie is replying.") : ""}
          </p>
          <MessageList
            messages={messages}
            isStreaming={isStreaming}
            slow={slow}
            city={profile.city}
            onSuggestion={(text) => sendMessage(text)}
            onRetry={handleRetry}
            onSendMessage={(text) => sendMessage(text)}
            onConfirmResponse={handleConfirmResponse}
          />
          <Composer
            disabled={isStreaming}
            onSend={(text) => sendMessage(text)}
            pendingConfirmation={pendingConfirmation}
            isStreaming={isStreaming}
            replyToSpeak={speechReply}
            initialValue={chatDraft}
            quickReplies={quickReplies}
          />
        </section>

        <SidePanel
          profile={profile}
          cart={cart}
          safetyLog={safetyLog}
          liveNode={liveNode}
          liveVisited={liveVisited}
          drawerOpen={sideOpen}
          onClose={() => setSideOpen(false)}
        />
      </main>
    </div>
  );
}
