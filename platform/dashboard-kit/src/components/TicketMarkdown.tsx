import { Children, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function TicketMarkdown({ body, ticketHref }: {
  body: string;
  ticketHref?: ((ref: string) => string) | undefined;
}) {
  // Only link plain prose. Existing links, code and other elements keep their own children.
  function prose(children: ReactNode) {
    if (!ticketHref) return children;
    return Children.map(children, (child) => {
      if (typeof child !== "string") return child;
      return child.split(/\b([A-Z]{2,4}-\d+)\b/g).map((part, index) =>
        index % 2 ? <a key={index} href={ticketHref(part)}>{part}</a> : part);
    });
  }

  return (
    <div className="ticket-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p>{prose(children)}</p>,
          li: ({ children, className }) => <li className={className}>{prose(children)}</li>,
          td: ({ children }) => <td>{prose(children)}</td>,
          table: ({ children }) => <div className="ticket-table"><table>{children}</table></div>,
          img: ({ alt, src }) => typeof src === "string" && src
            ? <a href={src}>{alt || "Image"}</a> : <span>{alt}</span>,
          input: ({ checked }) => <input type="checkbox" checked={!!checked} disabled />,
        }}
      >{body}</Markdown>
    </div>
  );
}
