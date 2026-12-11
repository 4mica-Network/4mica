import { links } from "@4mica/url";

export type SolutionPoint = {
  title: string;
  desc: string;
  icon: string;
};

export type SolutionUseCaseCard = {
  title: string;
  desc: string;
  icon: string;
};

export type SolutionUseCaseGroup = {
  label: string;
  cards: SolutionUseCaseCard[];
};

export type SolutionProcessStep = {
  order: string;
  title: string;
  desc: string;
};

export type SolutionResourceCard = {
  title: string;
  desc: string;
  icon: string;
  href: string;
};

export type SolutionFaq = {
  question: string;
  answer: string;
};

export type SolutionGroup = "customer" | "useCase";

export type SolutionContent = {
  slug: string;
  label: string;
  icon: string;
  group: SolutionGroup;
  description: string;
  headline: string;
  intro: string;
  seoTitle?: string;
  points: SolutionPoint[];
  useCases: SolutionUseCaseGroup[];
  process: SolutionProcessStep[];
  resources: SolutionResourceCard[];
  faqs: SolutionFaq[];
};

export const solutions: SolutionContent[] = [
  {
    slug: "facilitators",
    label: "Facilitators",
    icon: "ri-cloud-line",
    group: "customer",
    description: "Add credit-backed payments to your facilitator",
    headline: "Add credit-backed x402 payments to your facilitator.",
    intro:
      "4Mica is built first for facilitators. Add the 4mica-credit scheme to the facilitator you already run. Sellers get fast authorization and net settlement, while you keep the customer relationship and interface.",
    seoTitle: "For Facilitators | x402 Facilitator Infrastructure | 4Mica",
    points: [
      {
        title: "You stay the interface",
        desc: "Keep your endpoint, brand, and customer relationship. 4Mica runs behind them as the credit and clearing layer.",
        icon: "ri-shield-keyhole-line",
      },
      {
        title: "A scheme, not a stack",
        desc: "Advertise 4mica-credit in /supported and call 4Mica core from your settle path. You do not need to build collateral, netting, or settlement systems.",
        icon: "ri-puzzle-line",
      },
      {
        title: "Make micropayments viable",
        desc: "Requests are authorized off-chain in one round trip, making small payments practical.",
        icon: "ri-flashlight-line",
      },
    ],
    useCases: [
      {
        label: "For facilitator operators",
        cards: [
          {
            title: "Add credit to your scheme list",
            desc: "Keep your current schemes and add credit-backed payments from the same endpoint.",
            icon: "ri-stack-line",
          },
          {
            title: "Cut on-chain writes",
            desc: "Guarantees are netted within each settlement cycle, so settlement costs do not rise with every request.",
            icon: "ri-git-merge-line",
          },
          {
            title: "Keep control of trust",
            desc: "4Mica core verifies each signed guarantee, so the facilitator does not hold payer keys or customer funds.",
            icon: "ri-lock-2-line",
          },
        ],
      },
      {
        label: "For the sellers you serve",
        cards: [
          {
            title: "No seller-specific prefunding",
            desc: "Buyers use collateral-backed credit instead of topping up a separate balance with each seller.",
            icon: "ri-user-add-line",
          },
          {
            title: "Paid before delivery",
            desc: "The response is released only after core accepts the guarantee and returns the signed receipt.",
            icon: "ri-shield-check-line",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Advertise the scheme",
        desc: "Add 4mica-credit and the CAIP-2 networks you cover to your /supported response so clients can discover it.",
      },
      {
        order: "02",
        title: "Call core from your settle path",
        desc: "Submit the signed payment from your settle path, pass a route's validation requirement through when it sets one, and return the guarantee receipt.",
      },
      {
        order: "03",
        title: "Settle net positions",
        desc: "Payable guarantees settle as net positions on-chain when their cycle closes, instead of one transfer per request.",
      },
    ],
    resources: [
      {
        title: "Facilitator concepts",
        desc: "Learn how the facilitator connects sellers to 4Mica core and what it is responsible for.",
        icon: "ri-book-open-line",
        href: `${links.docs}/core-concepts/facilitator`,
      },
      {
        title: "Facilitator API reference",
        desc: "Start with /supported, then /verify, /settle, and /health.",
        icon: "ri-code-box-line",
        href: `${links.docs}/api-reference/facilitator/supported`,
      },
      {
        title: "Talk to the team",
        desc: "Discuss network support and settlement cadence for your deployment.",
        icon: "ri-chat-3-line",
        href: links.mailto.partnership,
      },
    ],
    faqs: [
      {
        question: "Do we have to run 4Mica core ourselves?",
        answer:
          "No. Your facilitator calls core over its API to submit signed payments and receive guarantee receipts. You can also point sellers at the hosted facilitator if you would rather not operate one at all.",
      },
      {
        question: "Do our sellers or buyers have to change clients?",
        answer:
          "They only need to register the 4mica-credit scheme. Buyers add the adapter to their current fetch wrapper, while sellers keep their existing x402 middleware and routes.",
      },
      {
        question: "Does the facilitator take custody of funds?",
        answer:
          "No. Collateral is held by the Treasury contract and authorization comes from the payer's EIP-712 signature. A facilitator can delay or reject a request but cannot rewrite an authorization or move funds.",
      },
      {
        question: "How is this different from settling each x402 request?",
        answer:
          "Per-request settlement puts one transfer on-chain per call. With the credit scheme, requests are authorized off-chain against collateral and only each participant's net position for a cycle is committed.",
      },
    ],
  },
  {
    slug: "api-providers",
    label: "API providers",
    icon: "ri-plug-line",
    group: "customer",
    description: "Charge per request without accounts",
    headline:
      "Charge per request without accounts, invoices, or prepaid balances.",
    intro:
      "Protect a route with x402 middleware, set a price, and receive stablecoins when each cycle settles. Buyers do not need an account, invoice, or prepaid balance.",
    seoTitle: "For API Providers | Charge Per Request with x402 | 4Mica",
    points: [
      {
        title: "Set a price per route",
        desc: "Set a price for each endpoint and let any buyer whose x402 client registers the 4mica-credit scheme pay on the first request.",
        icon: "ri-price-tag-3-line",
      },
      {
        title: "Paid before you respond",
        desc: "Return 402 with your price, and release the response only after 4Mica core accepts the guarantee.",
        icon: "ri-shield-check-line",
      },
      {
        title: "Clear payment records",
        desc: "High-frequency requests settle as net positions, with a guarantee record behind every amount.",
        icon: "ri-file-list-3-line",
      },
    ],
    useCases: [
      {
        label: "For API and platform teams",
        cards: [
          {
            title: "Monetize per call",
            desc: "Charge for inference, data, search, compute, or premium actions one request at a time.",
            icon: "ri-cpu-line",
          },
          {
            title: "Skip the signup funnel",
            desc: "Buyers can make a paid request without creating an account, receiving an API key, or adding a prepaid balance.",
            icon: "ri-user-shared-line",
          },
          {
            title: "Charge small amounts",
            desc: "Without an on-chain transaction for each request, settlement costs do not consume small payments.",
            icon: "ri-coins-line",
          },
        ],
      },
      {
        label: "For finance and ops",
        cards: [
          {
            title: "Settle in stablecoins",
            desc: "Receive payment in the assets enabled by your deployment. On Base that is USDC.",
            icon: "ri-exchange-dollar-line",
          },
          {
            title: "Audit each payment",
            desc: "Trace every net settlement back to the guarantees and receipts that produced it.",
            icon: "ri-search-eye-line",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Protect a route",
        desc: "Add the payment middleware to one endpoint and configure scheme, network, asset, price, and payTo.",
      },
      {
        order: "02",
        title: "Check, run, release",
        desc: "The middleware returns 402 with your price, checks the signed payment, runs your handler, and releases the response only once core accepts the guarantee.",
      },
      {
        order: "03",
        title: "Get paid each cycle",
        desc: "Accepted guarantees settle as net positions, without an on-chain transaction for every request.",
      },
    ],
    resources: [
      {
        title: "Payment middleware",
        desc: "Protect routes in Express, FastAPI, and Flask.",
        icon: "ri-code-box-line",
        href: `${links.docs}/seller/payment-middleware`,
      },
      {
        title: "Seller quick start",
        desc: "Turn an API, model, dataset, or workflow into a paid 4Mica resource.",
        icon: "ri-book-open-line",
        href: `${links.docs}/seller/quick-start`,
      },
      {
        title: "Pricing",
        desc: "What 4Mica costs as your settlement volume grows.",
        icon: "ri-price-tag-3-line",
        href: "/pricing",
      },
    ],
    faqs: [
      {
        question: "Do buyers need an account with us first?",
        answer:
          "No. A buyer arrives with collateral-backed credit and pays on the first request, so there is no signup, key issuance, or prepaid balance in front of your revenue.",
      },
      {
        question: "What happens if a buyer cannot cover the request?",
        answer:
          "4Mica core rejects a guarantee that is not backed in full, so no receipt is returned and the middleware answers 402 instead of your response. Your handler has already run by then, so for expensive work call the facilitator's /settle yourself before doing it.",
      },
      {
        question: "Which frameworks are supported?",
        answer:
          "Express in TypeScript, and FastAPI and Flask in Python. Other Node frameworks can mount the Express middleware, but those setups are not stable yet.",
      },
      {
        question: "Can we still price dynamically?",
        answer:
          "Yes. Fixed prices are advertised in the 402 response, and for variable work you can quote a task with a maximum amount, expiry, and completion rules.",
      },
    ],
  },
  {
    slug: "agent-frameworks",
    label: "Agent frameworks",
    icon: "ri-flow-chart",
    group: "customer",
    description: "Add payments to your agent framework",
    headline: "Give agents a built-in way to pay.",
    intro:
      "Register the credit scheme once, and agents can pay for APIs, tools, and data through normal HTTP requests. They spend against the operator's collateral and within the limits the operator sets.",
    seoTitle: "For Agent Frameworks and Agents | x402 Payments | 4Mica",
    points: [
      {
        title: "One integration for every agent",
        desc: "Register the scheme in your HTTP layer, and each agent signs with the operator's wallet key, with no funding step per agent.",
        icon: "ri-git-branch-line",
      },
      {
        title: "Operator-controlled budgets",
        desc: "Cap each payment, the running total, and the sellers an agent may pay in the SDK, and add task, time-window, and approval rules in your own policy.",
        icon: "ri-timer-flash-line",
      },
      {
        title: "Payment records by task",
        desc: "Each payment includes a request ID and a signed receipt, so you can trace it back to the task that caused it.",
        icon: "ri-shield-user-line",
      },
    ],
    useCases: [
      {
        label: "For framework maintainers",
        cards: [
          {
            title: "Make payments a built-in feature",
            desc: "Support paid tools in the framework instead of asking each user to build their own payment flow.",
            icon: "ri-tools-line",
          },
          {
            title: "Keep your current HTTP client",
            desc: "The credit scheme wraps the client your framework already uses. A 402 response becomes a signed retry.",
            icon: "ri-route-line",
          },
        ],
      },
      {
        label: "For teams running agents",
        cards: [
          {
            title: "Use one collateral position",
            desc: "One collateral position can back payments across services instead of keeping a balance with each provider.",
            icon: "ri-wallet-3-line",
          },
          {
            title: "Stop spending quickly",
            desc: "Pause signing, lower budgets, block a seller, or rotate credentials without changing agent code.",
            icon: "ri-stop-circle-line",
          },
          {
            title: "Reconcile by task",
            desc: "Group payments by task ID to see the cost of each run and the services it used.",
            icon: "ri-list-check-2",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Register the scheme",
        desc: "Add the 4mica-credit client adapter to the fetch or HTTP layer your framework hands to agents.",
      },
      {
        order: "02",
        title: "Set the operator's limits",
        desc: "Back the account with collateral and define the budgets and approval rules agents run inside.",
      },
      {
        order: "03",
        title: "Let agents pay",
        desc: "Each 402 response becomes a signed guarantee and retry. The payment belongs to the cycle that is open when it is signed.",
      },
    ],
    resources: [
      {
        title: "Buyer quick start",
        desc: "Give an agent spending power with limits, visibility, and payment proof.",
        icon: "ri-book-open-line",
        href: `${links.docs}/buyer/quick-start`,
      },
      {
        title: "Budgets and spending limits",
        desc: "Control how much an agent can spend, when it needs approval, and when it must stop.",
        icon: "ri-timer-flash-line",
        href: `${links.docs}/buyer/budgets-and-spending-limits`,
      },
      {
        title: "Automatic paid requests",
        desc: "Turn 402 responses into automatic paid retries from the client you already use.",
        icon: "ri-code-box-line",
        href: `${links.docs}/buyer/make-paid-requests-automatically`,
      },
    ],
    faqs: [
      {
        question: "Is an individual AI agent a 4Mica customer?",
        answer:
          "No. The customer is whoever operates the agent — the framework, the platform, or the team running it. That operator holds the collateral, sets the limits, and carries the commercial relationship. The agent is the end user that spends inside those limits, which is why there is no signup flow aimed at agents themselves.",
      },
      {
        question: "Does each agent need its own wallet and funding?",
        answer:
          "It needs a key to sign with, but not its own funding. Agents that sign with the operator's wallet spend against that wallet's collateral, so adding an agent does not mean funding another balance.",
      },
      {
        question: "How do we cap what an agent can spend?",
        answer:
          "The SDK caps each payment, the running total, and the sellers an agent may pay. Per-task, time-window, and approval rules live in your own agent policy, which decides whether a payment is signed at all.",
      },
      {
        question: "What happens when an agent misbehaves?",
        answer:
          "Pause execution, disable signing, remove sellers, lower budgets, or rotate credentials. Check for open guarantees before withdrawing collateral so nothing is settled against a position you are unwinding.",
      },
    ],
  },
  {
    slug: "agentic-commerce",
    label: "Agentic commerce",
    icon: "ri-robot-2-line",
    group: "useCase",
    description: "Payments for AI agents",
    headline: "Payments for autonomous agents.",
    intro:
      "Let AI agents pay during normal HTTP requests. They sign guarantees off-chain and spend against their operator's collateral, so each request can be authorized without prefunding each seller or an on-chain transaction.",
    points: [
      {
        title: "Pay per request",
        desc: "Agents spend on credit and settle later — no balance top-ups before each call.",
        icon: "ri-flashlight-line",
      },
      {
        title: "No gas per call",
        desc: "Thousands of spends batch into one on-chain settlement per cycle.",
        icon: "ri-gas-station-line",
      },
      {
        title: "Works with x402",
        desc: "Add the credit scheme to the x402 clients your agents already use.",
        icon: "ri-route-line",
      },
    ],
    useCases: [
      {
        label: "For agent builders",
        cards: [
          {
            title: "Let agents buy tools",
            desc: "Give autonomous workflows a payment method that works inside ordinary HTTP requests.",
            icon: "ri-tools-line",
          },
          {
            title: "Control spend windows",
            desc: "Set spending limits and validation deadlines so agents can move quickly inside defined risk bounds.",
            icon: "ri-timer-flash-line",
          },
          {
            title: "Keep payments out of the way",
            desc: "Agents can access paid resources without wallet pop-ups or prefunding steps.",
            icon: "ri-eye-off-line",
          },
        ],
      },
      {
        label: "For resource providers",
        cards: [
          {
            title: "Accept signed guarantees",
            desc: "Check every signed payment, and release paid content, compute, data, or actions only once core accepts it.",
            icon: "ri-shield-user-line",
          },
          {
            title: "Settle revenue in batches",
            desc: "Group high-frequency agent payments into settlement cycles that are easier to reconcile.",
            icon: "ri-stack-line",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Give the agent credit",
        desc: "Back the agent with collateral and the spending limits, payer, recipient, and terms it can sign against.",
      },
      {
        order: "02",
        title: "Attach a payment guarantee",
        desc: "The agent signs each request off-chain and the provider verifies the guarantee before responding.",
      },
      {
        order: "03",
        title: "Settle the cycle on-chain",
        desc: "Many small agent payments become one auditable net settlement, backed by the payer's collateral.",
      },
    ],
    resources: [
      {
        title: "x402 credit middleware",
        desc: "Wrap fetch or server middleware to accept 4Mica-backed x402 payments.",
        icon: "ri-code-box-line",
        href: "/developers#integration",
      },
      {
        title: "Protocol docs",
        desc: "Read the guarantee, netting, and settlement flows before production rollout.",
        icon: "ri-book-open-line",
        href: links.docs,
      },
      {
        title: "Talk through agent risk",
        desc: "Design collateral and limits for your agent network, and a dedicated deployment if it needs its own settlement cadence.",
        icon: "ri-chat-3-line",
        href: links.mailto.sales,
      },
    ],
    faqs: [
      {
        question:
          "Can an AI agent pay without holding funds in its own wallet?",
        answer:
          "The agent needs a wallet key to sign with, and that wallet's collateral backs what it spends. It does not need a balance with each seller: it attaches signed guarantees to requests, and settlement happens later on-chain.",
      },
      {
        question: "Does every agent request create a blockchain transaction?",
        answer:
          "No. Individual requests are authorized off-chain. The on-chain footprint is one net settlement per cycle.",
      },
      {
        question: "How do providers know a request will be paid?",
        answer:
          "The middleware checks the signed payment and releases the response only after 4Mica core accepts the guarantee and returns a signed receipt.",
      },
    ],
  },
  {
    slug: "ai-companies",
    label: "AI companies",
    icon: "ri-brain-line",
    group: "useCase",
    description: "Charge per API call",
    headline: "Charge for AI usage per request.",
    intro:
      "Charge for inference, tools, and API calls with credit-backed settlement. Customers pay as they go, and supported collateral can keep earning yield.",
    points: [
      {
        title: "Charge per call",
        desc: "Charge each request using signed guarantees instead of invoices.",
        icon: "ri-cpu-line",
      },
      {
        title: "Yield on collateral",
        desc: "Stablecoin deposits in a pool with a yield strategy, such as USDC on Base, are supplied to Aave and accrue yield while they back payments.",
        icon: "ri-percent-line",
      },
      {
        title: "TypeScript, Python, and Rust SDKs",
        desc: "Use TypeScript, Python, or Rust clients with your existing HTTP stack.",
        icon: "ri-terminal-box-line",
      },
    ],
    useCases: [
      {
        label: "For API teams",
        cards: [
          {
            title: "Monetize each inference",
            desc: "Price model calls, tool calls, embeddings, and data lookups without forcing prepaid balances.",
            icon: "ri-cpu-line",
          },
          {
            title: "Meter premium endpoints",
            desc: "Add payment checks to routes that are too costly to leave unmetered.",
            icon: "ri-speed-up-line",
          },
          {
            title: "Let customers start sooner",
            desc: "Let users and agents pay from an existing wallet without creating a prepaid account.",
            icon: "ri-user-add-line",
          },
        ],
      },
      {
        label: "For finance and ops",
        cards: [
          {
            title: "Reconcile by settlement cycle",
            desc: "Group many small requests into clear receivables and on-chain settlement records.",
            icon: "ri-file-list-3-line",
          },
          {
            title: "Earn on supported collateral",
            desc: "Supported collateral can earn yield while it backs payments.",
            icon: "ri-percent-line",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Add pricing to protected routes",
        desc: "Define which API endpoints require payment and what each request costs.",
      },
      {
        order: "02",
        title: "Verify payment headers",
        desc: "Use the middleware to check each signed payment before your handler runs, and release the response only once core accepts it.",
      },
      {
        order: "03",
        title: "Collect settled usage",
        desc: "Receive batched, auditable settlement instead of chasing invoices for tiny charges.",
      },
    ],
    resources: [
      {
        title: "SDK examples",
        desc: "Start with TypeScript or Python snippets for paid client and server flows.",
        icon: "ri-terminal-box-line",
        href: "/developers#integration",
      },
      {
        title: "Pricing models",
        desc: "Map per-call, per-tool, and per-output pricing to credit-backed settlement.",
        icon: "ri-price-tag-3-line",
        href: "/pricing",
      },
      {
        title: "Plan an API rollout",
        desc: "Walk through metering, limits, and settlement design with the 4Mica team.",
        icon: "ri-calendar-check-line",
        href: links.mailto.sales,
      },
    ],
    faqs: [
      {
        question: "Can 4Mica charge for individual API calls?",
        answer:
          "Yes. Each protected request can carry a signed payment guarantee, so you can meter inference, tools, data, and other API usage per call.",
      },
      {
        question: "Do customers need a new account balance inside my app?",
        answer:
          "No. Customers can pay through credit-backed x402 flows instead of maintaining a separate prepaid balance with you.",
      },
      {
        question: "How does this affect expensive AI workloads?",
        answer:
          "Payment verification happens before the response, so you can avoid serving costly compute to requests without a valid guarantee.",
      },
    ],
  },
  {
    slug: "cryptocurrency",
    label: "Cryptocurrency",
    icon: "ri-coin-line",
    group: "useCase",
    description: "On-chain settlement",
    headline: "Fast payments with on-chain settlement.",
    intro:
      "Authorize payments off-chain while keeping settlement enforceable on-chain. 4Mica core returns a signed receipt for every guarantee it accepts.",
    points: [
      {
        title: "On-chain guarantees",
        desc: "Every credit spend is backed by enforceable, auditable collateral.",
        icon: "ri-shield-check-line",
      },
      {
        title: "Built for EVM networks",
        desc: "Live on Base, with Base Sepolia and Ethereum Sepolia for testing. Ethereum mainnet is coming soon.",
        icon: "ri-links-line",
      },
      {
        title: "Non-custodial",
        desc: "Collateral remains in the Treasury contract, not in a 4Mica account.",
        icon: "ri-safe-2-line",
      },
    ],
    useCases: [
      {
        label: "For protocol teams",
        cards: [
          {
            title: "Keep an on-chain claim path",
            desc: "Use signed guarantees while keeping an on-chain path for claims and defaults. Disputes are settled off-chain before netting, by the validator a guarantee names.",
            icon: "ri-shield-check-line",
          },
          {
            title: "Reduce transaction pressure",
            desc: "Move high-frequency payments off-chain until there is a meaningful net position to settle.",
            icon: "ri-arrow-left-right-line",
          },
          {
            title: "Support EVM networks",
            desc: "Build on Base today with the same contracts and SDKs that will run on Ethereum mainnet.",
            icon: "ri-links-line",
          },
        ],
      },
      {
        label: "For wallet users",
        cards: [
          {
            title: "Deposit once",
            desc: "Back many payment interactions from a single collateral position instead of signing every spend on-chain.",
            icon: "ri-wallet-3-line",
          },
          {
            title: "Withdraw with clear rules",
            desc: "Withdrawals wait a grace period, so a missed payment can still be covered from collateral before funds leave.",
            icon: "ri-lock-unlock-line",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Deposit collateral",
        desc: "Users deposit supported assets into the Treasury contract and keep a position that backs future spends.",
      },
      {
        order: "02",
        title: "Issue off-chain receipts",
        desc: "Payment guarantees are signed and verified off-chain, and core returns a signed receipt for each one.",
      },
      {
        order: "03",
        title: "Claim or settle on-chain",
        desc: "Participants settle net obligations through the protocol instead of broadcasting every micro-payment.",
      },
    ],
    resources: [
      {
        title: "Settlement architecture",
        desc: "Understand how guarantees, receipts, and collateral interact.",
        icon: "ri-node-tree",
        href: `${links.docs}/core-concepts/settlements`,
      },
      {
        title: "Security model",
        desc: "Review the custody model, validation deadlines, and withdrawal timing.",
        icon: "ri-lock-line",
        href: links.docsSecurity,
      },
      {
        title: "Discuss chain support",
        desc: "Coordinate network requirements for your protocol or app.",
        icon: "ri-chat-3-line",
        href: links.mailto.sales,
      },
    ],
    faqs: [
      {
        question: "Is 4Mica custodial?",
        answer:
          "No. Collateral is held by the Treasury contract against each user's own position. It leaves through that user's withdrawal, or through the ClearingHouse, the only contract holding the Treasury's controller role, which takes no more than the user signed for to cover their unpaid net debit. Governance can grant that role elsewhere, after a delay of at least 72 hours on Base.",
      },
      {
        question: "Why not settle every cryptocurrency payment directly?",
        answer:
          "Direct settlement works for larger transfers, but high-frequency micro-payments become expensive and slow. 4Mica keeps authorization fast and batches final settlement.",
      },
      {
        question: "Which chains can this support?",
        answer:
          "4Mica is live on Base, and Ethereum mainnet is coming soon. Base Sepolia and Ethereum Sepolia are the test networks. The contracts are EVM contracts, so other EVM networks can follow.",
      },
    ],
  },
  {
    slug: "marketplaces",
    label: "Marketplaces",
    icon: "ri-store-2-line",
    group: "useCase",
    description: "Batch buyer payouts",
    headline: "Net settlement for marketplaces.",
    intro:
      "Replace many individual transfers with net settlement per cycle. Buyers spend against collateral-backed credit, and sellers receive auditable payment guarantees.",
    points: [
      {
        title: "Batch settlement",
        desc: "Aggregate a cycle of payments into fewer on-chain transactions.",
        icon: "ri-stack-line",
      },
      {
        title: "Backed seller payments",
        desc: "Signed guarantees make seller payments auditable and enforceable.",
        icon: "ri-hand-coin-line",
      },
      {
        title: "Lower fees",
        desc: "Reduce the gas cost that makes small payments impractical.",
        icon: "ri-coins-line",
      },
    ],
    useCases: [
      {
        label: "For marketplace operators",
        cards: [
          {
            title: "Net buyer activity",
            desc: "Aggregate many purchases into cycle-level obligations instead of one transfer per order.",
            icon: "ri-shopping-bag-3-line",
          },
          {
            title: "Guarantee seller payouts",
            desc: "Give sellers cryptographic evidence that accepted purchases are backed by collateral.",
            icon: "ri-hand-coin-line",
          },
          {
            title: "Lower micro-payment friction",
            desc: "Make tiny digital goods, API calls, and service tasks viable without fee drag.",
            icon: "ri-scales-3-line",
          },
        ],
      },
      {
        label: "For marketplace participants",
        cards: [
          {
            title: "Buy without repeated top-ups",
            desc: "Spend across sellers from a credit-backed position rather than refilling balances constantly.",
            icon: "ri-bank-card-line",
          },
          {
            title: "Track settlement status",
            desc: "Expose simple states for authorized, netted, settled, and claimable payments.",
            icon: "ri-list-check-3",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Authorize buyer spends",
        desc: "Each purchase is represented by a signed guarantee tied to the buyer, seller, and amount.",
      },
      {
        order: "02",
        title: "Net both sides of the market",
        desc: "Buyer debits and seller credits are aggregated across the settlement cycle.",
      },
      {
        order: "03",
        title: "Settle the marketplace ledger",
        desc: "One settlement flow clears the cycle and gives sellers enforceable payout records.",
      },
    ],
    resources: [
      {
        title: "Settlement docs",
        desc: "How buyer guarantees, seller claims, and cycle settlement work.",
        icon: "ri-store-2-line",
        href: `${links.docs}/core-concepts/settlements`,
      },
      {
        title: "Batch settlement economics",
        desc: "Compare per-transaction settlement with netted marketplace cycles.",
        icon: "ri-bar-chart-grouped-line",
        href: "/pricing",
      },
      {
        title: "Design a rollout",
        desc: "Scope the buyer and seller experience with 4Mica.",
        icon: "ri-chat-3-line",
        href: links.mailto.sales,
      },
    ],
    faqs: [
      {
        question:
          "Can sellers trust payouts before the final settlement transaction?",
        answer:
          "Accepted purchases are backed by signed guarantees and collateral rules, giving sellers an auditable claim path.",
      },
      {
        question: "Does net settlement change marketplace fees?",
        answer:
          "It can reduce settlement overhead substantially because many small transfers are collapsed into fewer on-chain actions.",
      },
      {
        question: "What types of marketplaces fit this best?",
        answer:
          "Digital goods, agent services, APIs, compute, data, and other high-frequency markets benefit most from batched payment rails.",
      },
    ],
  },
  {
    slug: "platforms",
    label: "Platforms",
    icon: "ri-stack-line",
    group: "useCase",
    description: "Built-in usage billing",
    headline: "Usage-based payments for platforms.",
    intro:
      "Add credit-backed, usage-based payments to your platform once and make them available to every tenant.",
    points: [
      {
        title: "Integrate once",
        desc: "Add the middleware to your shared infrastructure and make credit payments available to every tenant.",
        icon: "ri-puzzle-line",
      },
      {
        title: "Configurable terms",
        desc: "Set prices, spend limits, and validation deadlines per customer.",
        icon: "ri-settings-3-line",
      },
      {
        title: "Works with existing services",
        desc: "Use it with services that accept crypto payments on-chain or off-chain.",
        icon: "ri-links-line",
      },
    ],
    useCases: [
      {
        label: "For platform teams",
        cards: [
          {
            title: "Expose payments to every tenant",
            desc: "Add credit-backed x402 once, then let builders configure paid routes and resources.",
            icon: "ri-layout-grid-line",
          },
          {
            title: "Use one payment model",
            desc: "Give teams the same credit, guarantee, and settlement model across products.",
            icon: "ri-instance-line",
          },
          {
            title: "Tune terms by customer",
            desc: "Support different limits, windows, and service requirements without custom payment plumbing.",
            icon: "ri-equalizer-line",
          },
        ],
      },
      {
        label: "For tenant builders",
        cards: [
          {
            title: "Launch paid features faster",
            desc: "Monetize APIs, automations, content, and tools using rails already embedded in the platform.",
            icon: "ri-rocket-2-line",
          },
          {
            title: "Keep users in the product",
            desc: "Charge within the product instead of sending users to a separate checkout.",
            icon: "ri-window-line",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Embed the payment layer",
        desc: "Integrate the client and server middleware into the platform's shared infrastructure.",
      },
      {
        order: "02",
        title: "Configure tenant terms",
        desc: "Set supported assets, prices, spend limits, and validation rules for each tenant or product line.",
      },
      {
        order: "03",
        title: "Operate one settlement system",
        desc: "Use consistent reporting, claims, and reconciliation across every builder using the platform.",
      },
    ],
    resources: [
      {
        title: "Payment middleware docs",
        desc: "Add the middleware to shared infrastructure and configure each route.",
        icon: "ri-guide-line",
        href: `${links.docs}/seller/payment-middleware`,
      },
      {
        title: "Developer examples",
        desc: "Show tenants how to add paid routes with familiar SDKs.",
        icon: "ri-code-s-slash-line",
        href: "/developers#integration",
      },
      {
        title: "Architecture review",
        desc: "Map 4Mica into your platform's billing, risk, and support model.",
        icon: "ri-chat-3-line",
        href: links.mailto.sales,
      },
    ],
    faqs: [
      {
        question: "Can a platform configure different rules per tenant?",
        answer:
          "Yes. Prices, accepted assets, protected routes, spend limits, and validation requirements are set in your own configuration, so they can differ per customer or product area.",
      },
      {
        question: "Do tenant builders need to understand the whole protocol?",
        answer:
          "No. Platform teams can expose higher-level SDKs or configuration while 4Mica handles the underlying guarantees and settlement.",
      },
      {
        question: "Can this sit beside existing billing?",
        answer:
          "Yes. 4Mica is best used where usage-based, agentic, or crypto-native payments need instant authorization and later settlement.",
      },
    ],
  },
  {
    slug: "enterprises",
    label: "Enterprises",
    icon: "ri-building-2-line",
    group: "useCase",
    description: "Credit rails at scale",
    headline: "Credit-backed payments at high volume.",
    intro:
      "Run high-volume payments with auditable settlement and clear failure states. Every guarantee is backed in full and settles through an on-chain contract.",
    points: [
      {
        title: "Auditable payment records",
        desc: "Trace each guarantee through its cycle and settlement.",
        icon: "ri-file-shield-2-line",
      },
      {
        title: "Configurable SLAs",
        desc: "Set service terms and validation deadlines that match your contracts.",
        icon: "ri-shield-keyhole-line",
      },
      {
        title: "Operational tooling",
        desc: "Monitor payment states, failures, and settlement activity.",
        icon: "ri-dashboard-3-line",
      },
    ],
    useCases: [
      {
        label: "For enterprise product teams",
        cards: [
          {
            title: "Support high-volume flows",
            desc: "Handle many small authorizations without making every interaction wait on-chain.",
            icon: "ri-dashboard-3-line",
          },
          {
            title: "Set clear settlement rules",
            desc: "Know the cycle windows, validation deadlines, and withdrawal grace period in advance.",
            icon: "ri-file-shield-2-line",
          },
          {
            title: "Integrate with existing systems",
            desc: "Bring credit-backed payment events into monitoring, reconciliation, and support operations.",
            icon: "ri-plug-line",
          },
        ],
      },
      {
        label: "For risk and finance",
        cards: [
          {
            title: "Audit every obligation",
            desc: "Trace signed guarantees, receipts, cycles, and claims end to end.",
            icon: "ri-search-eye-line",
          },
          {
            title: "Handle failures clearly",
            desc: "Know what happens when a payer delays, disputes, settles, or withdraws collateral.",
            icon: "ri-alarm-warning-line",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Map payment obligations",
        desc: "Identify the products, customers, and transaction types that need instant authorization.",
      },
      {
        order: "02",
        title: "Set controls and SLAs",
        desc: "Configure collateral, service windows, dispute assumptions, and operational reporting.",
      },
      {
        order: "03",
        title: "Scale with monitored settlement",
        desc: "Run production cycles with auditable records and clear escalation paths.",
      },
    ],
    resources: [
      {
        title: "Security model",
        desc: "Review controls, audit trails, and settlement states.",
        icon: "ri-building-4-line",
        href: links.docsSecurity,
      },
      {
        title: "Security questions",
        desc: "Start with the protocol FAQ and non-custodial settlement model.",
        icon: "ri-question-answer-line",
        href: "/#faq",
      },
      {
        title: "Contact sales",
        desc: "Discuss SLAs, implementation planning, and production rollout support.",
        icon: "ri-chat-3-line",
        href: links.mailto.sales,
      },
    ],
    faqs: [
      {
        question: "What makes 4Mica enterprise-ready?",
        answer:
          "It provides explicit payment states, auditable guarantees, published settlement windows, and collateral held in a contract rather than a 4Mica account.",
      },
      {
        question: "Can operations teams monitor failed or delayed settlement?",
        answer:
          "Yes. Cycles, open positions, payment deadlines, and pending withdrawals are readable through the SDK and core's API, so they can be surfaced in operational tooling.",
      },
      {
        question: "Is this intended to replace all enterprise payments?",
        answer:
          "No. It is strongest for high-volume, programmable, usage-based flows where instant authorization and batched settlement matter.",
      },
    ],
  },
  {
    slug: "startups",
    label: "Startups",
    icon: "ri-rocket-2-line",
    group: "useCase",
    description: "Start with a small integration",
    headline: "Start small and add payments as you grow.",
    intro:
      "Add credit-backed payments to your existing HTTP flow. Start on testnets, move to production, and keep the same integration.",
    points: [
      {
        title: "A small integration",
        desc: "Wrap your existing fetch client or middleware to add payments.",
        icon: "ri-code-s-slash-line",
      },
      {
        title: "No new wallet",
        desc: "Works with the accounts and HTTP clients you already use.",
        icon: "ri-wallet-3-line",
      },
      {
        title: "Use the same flow as you grow",
        desc: "Keep the same payment flow as request volume increases.",
        icon: "ri-line-chart-line",
      },
    ],
    useCases: [
      {
        label: "For founders",
        cards: [
          {
            title: "Charge for APIs early",
            desc: "Charge for useful endpoints without building a full billing system first.",
            icon: "ri-rocket-line",
          },
          {
            title: "Avoid prepaid wallet UX",
            desc: "Let users and agents pay as they go without forcing awkward top-up flows.",
            icon: "ri-wallet-line",
          },
          {
            title: "Keep the integration consistent",
            desc: "Use the same x402-compatible flow from testing to production.",
            icon: "ri-git-branch-line",
          },
        ],
      },
      {
        label: "For small teams",
        cards: [
          {
            title: "Start with SDKs",
            desc: "Add client and server wrappers around the HTTP stack you already use.",
            icon: "ri-terminal-window-line",
          },
          {
            title: "Grow into settlement controls",
            desc: "Begin simple, then add limits, reporting, and custom settlement terms as volume increases.",
            icon: "ri-line-chart-line",
          },
        ],
      },
    ],
    process: [
      {
        order: "01",
        title: "Protect one valuable route",
        desc: "Choose an endpoint or resource that should be paid and add the 4Mica middleware.",
      },
      {
        order: "02",
        title: "Test with credit payments",
        desc: "Send requests through an x402-compatible client and verify guarantees before serving responses.",
      },
      {
        order: "03",
        title: "Scale the same pattern",
        desc: "Add more paid routes, tune limits, and move from testnet experiments to production flows.",
      },
    ],
    resources: [
      {
        title: "Quick integration",
        desc: "Use the SDK snippets to get a paid route running quickly.",
        icon: "ri-flashlight-line",
        href: "/developers#integration",
      },
      {
        title: "Startup pricing",
        desc: "Understand the pieces that matter as usage grows.",
        icon: "ri-price-tag-3-line",
        href: "/pricing",
      },
      {
        title: "Founder support",
        desc: "Get help deciding where payments should enter your product.",
        icon: "ri-chat-3-line",
        href: links.mailto.sales,
      },
    ],
    faqs: [
      {
        question: "Can a startup integrate 4Mica before it has mature billing?",
        answer:
          "Yes. 4Mica is designed to wrap existing HTTP clients and middleware so teams can start with one paid route.",
      },
      {
        question: "Do I need to rebuild if volume increases?",
        answer:
          "No. The same credit-backed flow can scale from early experiments to larger settlement cycles.",
      },
      {
        question: "What should I monetize first?",
        answer:
          "Start with a route that has clear marginal cost or clear value, such as inference, data, premium actions, or automation.",
      },
    ],
  },
];

export const solutionSlugs = solutions.map((s) => s.slug);

export const getSolution = (slug: string): SolutionContent | undefined =>
  solutions.find((s) => s.slug === slug);

export const customerSolutions = solutions.filter(
  (s) => s.group === "customer",
);

export const useCaseSolutions = solutions.filter((s) => s.group === "useCase");
