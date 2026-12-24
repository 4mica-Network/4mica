# @4mica/mpp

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
