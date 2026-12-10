import { marked } from "marked";
import type { Token, Tokens } from "marked";

export type ElementName = "blockquote" | "br" | "code" | "em" | "h4" | "hr" | "li" | "ol" | "p" | "pre" | "strong" | "ul";
export type MarkdownNode = { text: string } | {
  tag: ElementName;
  children: MarkdownNode[];
  start?: number;
};

function render(tokens: Token[], depth: number): MarkdownNode[] {
  return tokens.flatMap((token): MarkdownNode[] => {
    if (depth > 24) return [{ text: token.raw }];
    const descendants = () => "tokens" in token && Array.isArray(token.tokens)
      ? render(token.tokens, depth + 1)
      : [{ text: "text" in token && typeof token.text === "string" ? token.text : token.raw }];
    const children = (tag: ElementName): MarkdownNode[] => [{ tag, children: descendants() }];

    switch (token.type) {
      case "space": return [];
      case "paragraph": return children("p");
      case "heading": return children("h4");
      case "strong": return children("strong");
      case "em": return children("em");
      case "blockquote": return children("blockquote");
      case "list":
        return [{
          tag: token.ordered ? "ol" : "ul",
          start: token.ordered && Number.isSafeInteger(token.start) ? token.start : undefined,
          children: token.items.map((item: Tokens.ListItem) => ({ tag: "li", children: render(item.tokens, depth + 1) })),
        }];
      case "codespan": return [{ tag: "code", children: [{ text: token.text }] }];
      case "code": return [{ tag: "pre", children: [{ tag: "code", children: [{ text: token.text }] }] }];
      case "hr": return [{ tag: "hr", children: [] }];
      case "br": return [{ tag: "br", children: [] }];
      case "link": return descendants();
      case "image": return [{ text: token.text }];
      case "text": return descendants();
      default: return [{ text: token.raw }];
    }
  });
}

export function markdownExcerpt(text: string): MarkdownNode[] {
  try {
    return render(marked.lexer(text, { gfm: false, silent: false }), 0);
  } catch {
    return [{ text }];
  }
}
