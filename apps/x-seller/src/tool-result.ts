// The type of a tool result, and a helper to create a failed one.

/** X returns its JSON as a string in `content[0].text`. */
export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

export const failure = (text: string): ToolResult => ({
  isError: true,
  content: [{ type: "text", text }],
});
