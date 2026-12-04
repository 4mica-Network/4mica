import os
from fourmica_sdk import FourMica

# 1. Connect your wallet
async with await FourMica.connect(
    private_key=os.environ["PRIVATE_KEY"], network="base-sepolia"
) as client:
    # 2. Deposit collateral once. Gasless.
    await client.deposit("5 USDC")
    # 3. Pay per request, on credit. That's it.
    response = await client.fetch("https://api.example.com/data")

    # What was paid for that response
    print(client.payment_for(response))
