import { FourMica } from "@4mica/sdk";

// 1. Connect your wallet
await using client = await FourMica.connect({
  privateKey: process.env.PRIVATE_KEY,
  network: "base-sepolia",
});
// 2. Deposit collateral once. Gasless.
await client.deposit("5 USDC");
// 3. Pay per request, on credit. That's it.
const response = await client.fetch("https://api.example.com/data");

// What was paid for that response
console.log(client.paymentFor(response));
