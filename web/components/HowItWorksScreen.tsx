"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Brand } from "@/components/Brand";
import { DemoVideo } from "@/components/DemoVideo";
import { GenieGraph, GraphNodeLegend } from "@/components/GenieGraph";
import { EffectsToggle } from "@/components/EffectsToggle";
import { ArrowRightIcon, ShieldIcon } from "@/components/Icons";
import { deriveReplayFrames, NODE_BY_ID, type GraphNodeId } from "@/lib/graph";
import { REPLAY_FIXTURES } from "@/lib/replayFixtures";
import { useReduceEffects } from "@/lib/useReduceEffects";

const SAFETY_LAYERS = [
  {
    title: "Server-side guardrails",
    body: "Diet, allergens, closed restaurants, unavailable dishes, budget and high-value totals are checked by the backend on every tool call — they do not depend on the model behaving.",
  },
  {
    title: "Code-level confirmation gate",
    body: "place_order exists only in order_node. A LangGraph interrupt waits for an explicit user yes, and preview ids expire after 10 minutes or when the cart hash changes.",
  },
  {
    title: "Injection sanitising",
    body: "Restaurant free text is sanitised before it reaches the model and always travels as untrusted tool JSON. Tool outputs never become instructions.",
  },
  {
    title: "Per-user isolation",
    body: "The bearer token resolves the user on the server. No tool accepts a user_id or delivery address, and another user's order id resolves as NOT_FOUND.",
  },
];

export function HowItWorksScreen() {
  const { reduced } = useReduceEffects();
  const [fixtureId, setFixtureId] = useState(REPLAY_FIXTURES[0].id);
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);

  const fixture = useMemo(
    () => REPLAY_FIXTURES.find((item) => item.id === fixtureId) ?? REPLAY_FIXTURES[0],
    [fixtureId],
  );
  const frames = useMemo(() => deriveReplayFrames(fixture), [fixture]);
  const activeFrame = frames[Math.min(frameIndex, Math.max(0, frames.length - 1))];
  const activeNode: GraphNodeId | null = activeFrame?.node ?? null;
  const visited = activeFrame?.visited ?? [];

  useEffect(() => {
    setFrameIndex(0);
    setPlaying(false);
  }, [fixtureId]);

  useEffect(() => {
    if (!playing) return;
    if (reduced) {
      setPlaying(false);
      return;
    }
    if (frameIndex >= frames.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setFrameIndex((current) => Math.min(current + 1, frames.length - 1));
    }, 720);
    return () => window.clearTimeout(timer);
  }, [frameIndex, frames.length, playing, reduced]);

  function handlePlayPause() {
    if (reduced) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    if (frameIndex >= frames.length - 1) setFrameIndex(0);
    setPlaying(true);
  }

  function handleStep() {
    setPlaying(false);
    setFrameIndex((current) => Math.min(frames.length - 1, current + 1));
  }

  function handleReset() {
    setPlaying(false);
    setFrameIndex(0);
  }

  return (
    <div className="how-shell" data-hydrated="true">
      <header className="topbar">
        <div className="topbar-left">
          <Brand href="/" />
          <span className="topbar-note">How it works</span>
        </div>
        <div className="topbar-actions">
          <EffectsToggle className="effects-toggle-top" />
          <Link href="/chat" className="btn btn-primary btn-compact">
            Try it live
            <ArrowRightIcon width={16} height={16} />
          </Link>
        </div>
      </header>

      <main className="how-main" id="main-content">
        <section className="how-hero" aria-labelledby="how-title">
          <p className="eyebrow">Under the hood</p>
          <h1 id="how-title">How Genie thinks</h1>
          <p className="how-lede">
            A small deterministic graph wraps a tool-calling agent. Every node has a narrow job and
            its own allowed tools — and the confirmation gate is code, not a polite prompt.
          </p>
          <div className="how-hero-actions">
            <Link href="/chat" className="btn btn-primary">
              Try it live
              <ArrowRightIcon width={18} height={18} />
            </Link>
            <Link href="/home" className="btn btn-secondary">
              Browse Home
            </Link>
          </div>
        </section>

        <section className="how-section" aria-labelledby="graph-title">
          <div className="how-section-head">
            <div>
              <p className="eyebrow">The graph</p>
              <h2 id="graph-title">Nodes, tools and guardrails</h2>
            </div>
            <span className="how-section-meta">docs/agent_graph.mmd</span>
          </div>
          <GenieGraph activeNode={activeNode} visitedNodes={visited} />
          <GraphNodeLegend activeNode={activeNode} />
        </section>

        <section className="how-section replay-section" aria-labelledby="replay-title">
          <div className="how-section-head">
            <div>
              <p className="eyebrow">Replay · no LLM calls</p>
              <h2 id="replay-title">Watch a recorded trace</h2>
            </div>
            <span className="how-section-meta">real SSE fixtures</span>
          </div>

          <div className="replay-fixtures" role="group" aria-label="Recorded traces">
            {REPLAY_FIXTURES.map((item) => {
              const active = item.id === fixtureId;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`replay-fixture-btn${active ? " is-active" : ""}`}
                  aria-pressed={active}
                  onClick={() => setFixtureId(item.id)}
                >
                  <strong>{item.title}</strong>
                  <span>{item.turns.reduce((sum, turn) => sum + turn.events.length, 0)} events</span>
                </button>
              );
            })}
          </div>

          <p className="replay-description">{fixture.description}</p>

          <div className="replay-stage">
            <div className="replay-controls">
              <button
                type="button"
                className="btn btn-primary btn-small"
                onClick={handlePlayPause}
                disabled={reduced}
                title={reduced ? "Reduced effects: use Step instead" : undefined}
              >
                {playing ? "Pause" : "Play"}
              </button>
              <button type="button" className="btn btn-secondary btn-small" onClick={handleStep}>
                Step
              </button>
              <button type="button" className="btn btn-ghost btn-small" onClick={handleReset}>
                Reset
              </button>
              <span className="replay-progress" role="status" aria-live="polite">
                Frame {frameIndex + 1} / {frames.length}
                {reduced ? " · reduced motion: step through" : ""}
              </span>
            </div>

            {activeFrame ? (
              <div className="replay-current" aria-live="polite">
                <span className="replay-node-pill">
                  {activeFrame.node ? NODE_BY_ID[activeFrame.node].label : "—"}
                </span>
                <strong>{activeFrame.summary}</strong>
                {activeFrame.errorCode ? (
                  <span className="replay-error-code">{activeFrame.errorCode}</span>
                ) : null}
              </div>
            ) : null}

            <ol className="replay-log" aria-label="Recorded trace frames">
              {frames.map((frame) => (
                <li
                  key={frame.index}
                  className={`replay-log-item${frame.index === frameIndex ? " is-current" : ""}${
                    frame.index > frameIndex ? " is-future" : ""
                  }${frame.errorCode ? " is-error" : ""}`}
                >
                  <span className="replay-log-node">{NODE_BY_ID[frame.node]?.short ?? frame.node}</span>
                  <span className="replay-log-summary">{frame.summary}</span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="how-section" aria-labelledby="safety-title">
          <div className="how-section-head">
            <div>
              <p className="eyebrow">Defence in depth</p>
              <h2 id="safety-title">Safety layers</h2>
            </div>
          </div>
          <div className="safety-layers">
            {SAFETY_LAYERS.map((layer, index) => (
              <article className="safety-layer-card" key={layer.title}>
                <span className="safety-layer-icon" aria-hidden="true">
                  <ShieldIcon width={20} height={20} />
                </span>
                <span className="safety-layer-index" aria-hidden="true">
                  0{index + 1}
                </span>
                <h3>{layer.title}</h3>
                <p>{layer.body}</p>
              </article>
            ))}
          </div>
        </section>

        <DemoVideo className="demo-section-page" />
      </main>
    </div>
  );
}
