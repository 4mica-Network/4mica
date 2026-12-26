# @4mica/mpp

## 0.2.0

### Minor Changes

- 63f57f4: The MPP payment method is now named `clearing`. It was `credit`.

  `@4mica/mpp` sends `method="clearing"` in challenges and receipts, and exports
  `clearing` from `@4mica/mpp/server` and `@4mica/mpp/client` in place of
  `credit`. Replace `credit.charge(...)` with `clearing.charge(...)`.

  `@4mica/sdk` adds `MPP_METHOD_CLEARING` and pays a challenge under either name,
  so a buyer on this version still pays a seller that has not been updated.
  `4mica fetch` and `4mica mcp call` do the same. A seller on this version is
  not payable by `@4mica/sdk` 2.6.0 or `@4mica/cli` 0.9.1 and earlier.

  The x402 scheme name, `4mica-credit`, is unchanged.

### Patch Changes

- Updated dependencies [63f57f4]
  - @4mica/sdk@2.7.0

## 0.1.0

### Minor Changes

- 35d775c: New package: 4Mica credit as a payment method for the Machine Payments
  Protocol, built on `mppx`. The method is `credit` with the `charge` intent.
  `credit.charge` from `@4mica/mpp/server` verifies and settles through the 4Mica
  facilitator and puts the guarantee on the receipt, over HTTP and over MCP.
  `credit.charge` from `@4mica/mpp/client` lets an `mppx` client pay with a 4Mica
  client.

### Patch Changes

- Updated dependencies [35d775c]
- Updated dependencies [5942534]
  - @4mica/sdk@2.6.0
