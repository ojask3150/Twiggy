"use client";

import {
  GENIE_EDGES,
  GENIE_NODES,
  NODE_BY_ID,
  type GraphEdge,
  type GraphNodeId,
} from "@/lib/graph";

interface GenieGraphProps {
  activeNode?: GraphNodeId | null;
  visitedNodes?: GraphNodeId[];
  compact?: boolean;
}

function edgePath(edge: GraphEdge): string | null {
  if (edge.from === "start" || edge.from === "end") return null;
  if (edge.to === "end") return null;
  const from = NODE_BY_ID[edge.from];
  const to = NODE_BY_ID[edge.to];
  if (!from || !to) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dy) < 20) return `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  const cx1 = from.x;
  const cy1 = from.y + dy * 0.45;
  const cx2 = to.x;
  const cy2 = to.y - dy * 0.45;
  void dx;
  return `M ${from.x} ${from.y} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${to.x} ${to.y}`;
}

export function GenieGraph({ activeNode = null, visitedNodes = [], compact = false }: GenieGraphProps) {
  if (compact) {
    return (
      <ol className="mini-graph" aria-label="Genie graph reacting to live events">
        {GENIE_NODES.map((node) => {
          const active = activeNode === node.id;
          const visited = visitedNodes.includes(node.id);
          return (
            <li
              key={node.id}
              className={`mini-graph-node${active ? " is-active" : ""}${visited ? " is-visited" : ""}`}
              aria-current={active ? "step" : undefined}
            >
              {node.short}
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <div className="genie-graph-wrap">
      <div className="genie-graph" role="img" aria-label="Animated Genie graph from docs/agent_graph.mmd">
        <svg className="genie-graph-svg" viewBox="0 0 1000 620" aria-hidden="true">
          <defs>
            <marker id="graph-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
            </marker>
          </defs>
          {GENIE_EDGES.map((edge, index) => {
            const d = edgePath(edge);
            if (!d) return null;
            const touchesActive =
              activeNode !== null && (edge.from === activeNode || edge.to === activeNode);
            const touchesVisited =
              visitedNodes.includes(edge.from as GraphNodeId) &&
              visitedNodes.includes(edge.to as GraphNodeId);
            return (
              <path
                key={`${edge.from}-${edge.to}-${index}`}
                d={d}
                className={`genie-edge${touchesActive ? " is-active" : ""}${
                  touchesVisited ? " is-visited" : ""
                }${edge.dashed ? " is-dashed" : ""}`}
                markerEnd="url(#graph-arrow)"
              />
            );
          })}
        </svg>
        {GENIE_NODES.map((node) => {
          const active = activeNode === node.id;
          const visited = visitedNodes.includes(node.id);
          return (
            <div
              key={node.id}
              className={`genie-node${active ? " is-active" : ""}${visited ? " is-visited" : ""}`}
              style={{ left: `${node.x / 10}%`, top: `${node.y / 6.2}%` }}
              data-node={node.id}
            >
              <span className="genie-node-dot" aria-hidden="true" />
              <span className="genie-node-label">{node.label}</span>
              <span className="genie-node-tools">
                {node.tools.length ? node.tools.join(" · ") : "no tools"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function GraphNodeLegend({ activeNode = null }: { activeNode?: GraphNodeId | null }) {
  return (
    <ol className="graph-node-legend">
      {GENIE_NODES.map((node) => (
        <li
          key={node.id}
          className={`graph-node-card${activeNode === node.id ? " is-active" : ""}`}
        >
          <div className="graph-node-card-head">
            <span className="graph-node-index" aria-hidden="true">
              {GENIE_NODES.findIndex((item) => item.id === node.id) + 1}
            </span>
            <h3>{node.label}</h3>
          </div>
          <p>{node.description}</p>
          <div className="graph-tool-chips" aria-label={`${node.label} allowed tools`}>
            {node.tools.length > 0 ? (
              node.tools.map((tool) => (
                <code key={tool}>{tool}</code>
              ))
            ) : (
              <span className="graph-no-tools">no tools</span>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
