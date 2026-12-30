import { describe, expect, it } from "vitest";
import { parseMessage } from "./rpc.js";

describe("parseMessage", () => {
  it("skips keep-alives and notifications before the response", () => {
    const body =
      ': ping\r\n\r\ndata: {"method":"notifications/progress"}\r\n\r\nevent: message\r\ndata: {"id":1,"result":{}}\r\n\r\n';
    expect(parseMessage(body)).toEqual({ id: 1, result: {} });
  });

  it("reads a plain JSON body, and nothing from another", () => {
    expect(parseMessage('{"id":1,"result":{}}')).toEqual({ id: 1, result: {} });
    expect(parseMessage("<html>")).toBeUndefined();
  });
});
