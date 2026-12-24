import type { ReactNode } from "react";
import { parseMarkdown, type Align, type Block, type Inline } from "@/lib/markdown";

function alignStyle(align: Align | undefined) {
  return align ? { textAlign: align } : undefined;
}

function renderInline(nodes: Inline[], keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];

  nodes.forEach((node, index) => {
    const key = `${keyPrefix}-${index}`;
    if (node.type === "text") {
      node.value.split("\n").forEach((part, lineIndex) => {
        if (lineIndex > 0) out.push(<br key={`${key}-br-${lineIndex}`} />);
        if (part) out.push(part);
      });
    } else if (node.type === "strong") {
      out.push(<strong key={key}>{renderInline(node.children, key)}</strong>);
    } else if (node.type === "em") {
      out.push(<em key={key}>{renderInline(node.children, key)}</em>);
    } else if (node.type === "code") {
      out.push(
        <code className="md-code" key={key}>
          {node.value}
        </code>,
      );
    } else {
      const external = !node.href.startsWith("/");
      out.push(
        <a
          className="md-link"
          href={node.href}
          key={key}
          rel={external ? "noopener noreferrer" : undefined}
          target={external ? "_blank" : undefined}
        >
          {renderInline(node.children, key)}
        </a>,
      );
    }
  });

  return out;
}

function renderBlocks(blocks: Block[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (block.type) {
      case "paragraph":
        return <p key={key}>{renderInline(block.children, key)}</p>;
      case "heading": {
        const level = Math.min(block.level + 1, 6);
        const Tag = `h${level}` as "h2" | "h3" | "h4" | "h5" | "h6";
        return (
          <Tag className="md-h" key={key}>
            {renderInline(block.children, key)}
          </Tag>
        );
      }
      case "list": {
        const Tag = block.ordered ? "ol" : "ul";
        return (
          <Tag className={`md-list${block.ordered ? " md-list-ordered" : ""}`} key={key}>
            {block.items.map((item, itemIndex) => (
              <li key={`${key}-${itemIndex}`}>
                {renderInline(item, `${key}-${itemIndex}`)}
              </li>
            ))}
          </Tag>
        );
      }
      case "table":
        return (
          <div className="md-table-wrap" key={key}>
            <table className="md-table">
              <thead>
                <tr>
                  {block.header.map((cell, cellIndex) => (
                    <th key={cellIndex} style={alignStyle(block.align[cellIndex])}>
                      {renderInline(cell, `${key}-h-${cellIndex}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex} style={alignStyle(block.align[cellIndex])}>
                        {renderInline(cell, `${key}-${rowIndex}-${cellIndex}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "code":
        return (
          <pre className="md-pre" key={key}>
            <code>{block.value}</code>
          </pre>
        );
      case "quote":
        return (
          <blockquote className="md-quote" key={key}>
            {renderBlocks(block.blocks, key)}
          </blockquote>
        );
      case "hr":
        return <hr className="md-hr" key={key} />;
    }
  });
}

interface MarkdownProps {
  content: string;
  caret?: boolean;
}

export function Markdown({ content, caret = false }: MarkdownProps) {
  return (
    <div className="md">
      {renderBlocks(parseMarkdown(content), "md")}
      {caret ? <span className="stream-caret" aria-hidden="true" /> : null}
    </div>
  );
}
