---
"@4mica/sdk": minor
---

`FourMica.callTool(mcpClient, call)` calls an MCP tool and pays it
like `fetch` pays a url when it asks over x402, within the same spend limits;
`paymentFor(result)` says what was paid. The SDK does not depend on the MCP
SDK: any client with its `callTool` works. A payment the seller refuses for
something the payer can fix, such as a checkpoint core wants, is fixed and
paid once more, as `fetch` does.

`PaymentProtocol` now reads and writes plain objects, and a new
`PaymentTransport` carries them over HTTP or MCP.
