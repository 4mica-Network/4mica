import { partners } from "./partners";

export const en = {
  partners,
  common: {
    brandName: "4Mica",
    logoAlt: "4Mica logo",
    actions: {
      talkToSales: "Talk to our team",
      tryForFree: "Try for free",
      startBuilding: "Start building",
      seeHowItWorks: "See how it works",
      chatWithUs: "Chat with us",
      starOnGithub: "Star on GitHub",
      meetTheTeam: "Meet the team",
      buildWithUs: "Build with us",
    },
    a11y: {
      toggleMobileMenu: "Toggle mobile menu",
      toggleMenu: "Toggle menu",
      email4Mica: "Email 4Mica",
      github: "4Mica on GitHub",
      linkedin: "4Mica on LinkedIn",
      x: "4Mica on X",
    },
  },
  navigation: {
    solutions: "Solutions",
    developers: "Developers",
    pricing: "Pricing",
    byCustomer: "By customer",
    byUseCase: "By use case",
    developersOverview: "How it works",
    developersOverviewDescription: "Deposit, spend, net, and settle in code",
    documentation: "Documentation",
    documentationDescription: "Guides, SDKs, and API reference",
    apiStatus: "API status",
    apiStatusDescription: "Live uptime",
    apiChangelog: "API changelog",
    apiChangelogDescription: "Releases and updates",
    librariesAndSdks: "Libraries and SDKs",
    librariesAndSdksDescription: "TypeScript, Python, and Rust",
    blog: "Blog",
    blogDescription: "Engineering notes and product updates",
  },
  footer: {
    sections: {
      solutions: "Solutions",
      product: "Product",
      developers: "Developers",
      company: "Company",
      support: "Support",
      resources: "Resources",
    },
    product: {
      solution: "Solution",
      pricing: "Pricing",
      systemStatus: "System status",
    },
    company: {
      about: "About",
      jobs: "Careers",
      team: "Team",
      partners: "Partners",
      roadmap: "Roadmap",
      contactSales: "Contact sales",
    },
    support: {
      getSupport: "Get support",
    },
    resources: {
      blog: "Blog",
      restrictedBusinesses: "Prohibited and restricted businesses",
      sitemap: "Sitemap",
      privacy: "Privacy",
      terms: "Terms",
      dpa: "DPA",
    },
  },
  home: {
    hero: {
      titlePrefix: "The",
      rotatingWords: [
        "clearing house",
        "payment infrastructure",
        "transaction layer",
      ],
      titleConnector: "for",
      titleLine2: "the agentic economy",
      subtitle:
        "4Mica gives agents one place to pay on credit, earn yield on their collateral, and settle net on-chain, without a transfer or a gas fee for every request.",
    },
    faqs: [
      {
        question: "Does 4Mica work with existing x402 clients?",
        answer:
          "Yes, as long as the client and server can register the 4mica-credit scheme. Buyers add the scheme adapter to the fetch wrapper they already use; sellers configure their x402 middleware to advertise and verify it. You do not need to change your HTTP logic.",
      },
      {
        question: "What assets does 4Mica support?",
        answer:
          "ETH and the stablecoins each network lists: USDC on Base, and Aave's test USDC and USDT on the testnets. A route only accepts the asset it advertises, so check the network's token list before going live.",
      },
      {
        question: "How does yield work?",
        answer:
          "Stablecoin collateral sits in the Treasury contract. A stablecoin pool with a yield strategy supplies its backing to Aave v3; on Base that is the USDC pool. It keeps accruing while it is reserved for guarantees, and the yield belongs to the payer's position, net of a protocol yield fee where one is set (0.1% of the yield on Base), not to the seller. A pool without a strategy, and ETH collateral, earn nothing. Yield is variable and not guaranteed, so check the deployment before depositing production funds.",
      },
      {
        question: "What is a clearing layer?",
        answer:
          "It is the layer between authorising a payment and moving money. Instead of a transfer per request, buyers sign collateral-backed guarantees that are grouped into settlement cycles. A cycle accepts guarantees, closes, computes one net position per participant, and commits those positions on-chain — the same job a clearing house does for traditional payments.",
      },
      {
        question: "How is 4Mica different from standard x402?",
        answer:
          "Standard x402 turns every request into its own on-chain transfer. 4Mica's 4mica-credit scheme authorises the request against collateral-backed credit and settles later, so requests clear off-chain in one round trip and only net positions ever move on-chain.",
      },
      {
        question: "Who should integrate 4Mica?",
        answer:
          "x402 facilitators first: adding the 4mica-credit scheme lets every seller behind your endpoint take credit-backed payments, with 4Mica running as the clearing layer behind your brand. Then API and service providers who want to charge per request without accounts, invoices, or prepaid balances, and agent frameworks that want paid tool use built in. The fit is high-volume, low-value payments where checkout and invoicing infrastructure is the bottleneck.",
      },
      {
        question: "How does 4Mica reduce settlement costs?",
        answer:
          "Authorisation is separated from settlement. For each request, there is an off-chain signature and a check by 4Mica core — no chain write, no gas. Guarantees then settle as net positions when their cycle closes: if you signed 40 USDC of guarantees and were paid 27 USDC, you pay one net debit of 13 USDC, however many requests that covered. Netting changes settlement movement, not payment history — every individual record stays intact.",
      },
      {
        question: "Is 4Mica live on mainnet?",
        answer:
          "Yes. Base (eip155:8453) and Ethereum (eip155:1) are the production networks. Base Sepolia (eip155:84532) and Ethereum Sepolia (eip155:11155111) are the test networks. We recommend building against Base Sepolia first and moving to mainnet once your flows are tested.",
      },
      {
        question: "How can facilitators integrate 4Mica?",
        answer:
          "Existing x402 facilitators add the 4mica-credit scheme to their /supported response, call 4Mica core from their settle logic to submit the signed payment and return the guarantee receipt, pass a route's validation requirement through when it sets one, and use CAIP-2 network identifiers. You can also point sellers at the hosted facilitator instead of running your own.",
      },
      {
        question: "What is a payment guarantee?",
        answer:
          "The buyer's signed commitment to pay a specific amount to a specific recipient. It binds payer, recipient, amount, asset, settlement cycle, request ID, and timestamp, and travels with the request. 4Mica core verifies the signature, checks that the guarantee is backed in full, and returns a signed guarantee receipt — that receipt is what proves the guarantee was accepted.",
      },
      {
        question: "When does settlement happen?",
        answer:
          "Cycles run for 24 hours by default. When a cycle ends, core computes one net position per participant, commits the positions on-chain, and opens a payment window for debtors to pay and creditors to claim. The windows are deployment parameters and the testnets run shorter ones, so read the deadlines the SDK reports rather than hard-coding a schedule.",
      },
      {
        question: "How are disputes handled?",
        answer:
          "A plain guarantee is payable as soon as core accepts it. A validated guarantee names a validator, a subject, and a deadline in the signed payload and becomes payable only if that validator approves in time: a rejection marks it disputed, an unanswered deadline cancels it, and both release the payer's collateral. 4Mica records signatures, receipts, lifecycle state, and settlement evidence; subjective quality, retries, and refunds stay a product policy decision.",
      },
      {
        question: "How do withdrawals work?",
        answer:
          "Withdrawals are request-and-finalize with a grace period in between. Finalization checks only that the grace period fixed at request time has passed and that a stablecoin pool can pay out, then pays the smaller of the request and your remaining balance. It does not check open guarantees: a payment you miss in the meantime is taken from your collateral first, so settle open obligations before you withdraw. The grace period is set per deployment, and the SDK reports when a pending withdrawal is ready.",
      },
    ],
    steps: [
      {
        num: "01",
        badge: "Deposit",
        title: "Deposit collateral once",
        desc: "Stablecoin collateral in a pool with a yield strategy, such as USDC on Base, is supplied to Aave and earns yield. One deposit backs payments to every seller on that network.",
        layer: 2,
        caption:
          "Collateral is deposited once and keeps earning yield underneath.",
        code: `// Gasless: sign an authorization,
// the facilitator submits it and pays the gas
await client.deposit("1000 USDC");`,
      },
      {
        num: "02",
        badge: "Spend",
        title: "Spend on credit: instant, off-chain",
        desc: "The agent signs an EIP-712 guarantee and 4Mica core returns a signed receipt. No gas, no chain transaction. Verified in milliseconds.",
        layer: 0,
        caption:
          "Each request pays over x402 with a signed guarantee. Nothing touches the chain.",
        code: `// Answers the 402 with a signed guarantee and retries
const response = await client.fetch("https://api.example.com/data");

console.log(client.paymentFor(response));
// HTTP 200 OK. No gas, no chain write.`,
      },
      {
        num: "03",
        badge: "Netting",
        title: "Netting across the cycle",
        desc: "The cycle closes every 24 hours by default. Everything a participant owes and is owed collapses into one net position.",
        layer: 1,
        caption:
          "4Mica nets the cycle: 55 guarantees become one position per participant.",
        code: `// The cycle closes (every 24 hours by default), netting begins
// Flows this cycle:
Alice → Bob:  800 USDC  (40 guarantees)
Bob → Alice:  300 USDC  (15 guarantees)
// net_debit[Alice]  = max(800 - 300, 0) = 500 USDC
// net_credit[Bob]   = 500 USDC
// 55 guarantees turn into 1 net position per participant`,
      },
      {
        num: "04",
        badge: "Settle",
        title: "Settle on-chain with one net payment",
        desc: "Net debtors pay once. Creditors claim once. A missed payment is taken from the debtor's collateral.",
        layer: 3,
        caption:
          "One net payment settles on-chain. Collateral covers any default.",
        code: `// Pays what the wallet owes and claims what it is owed.
// Alice pays her net position: 500 USDC, not 800. Gasless.
const results = await client.settle();

// 55 off-chain payments → 1 net payment on-chain`,
      },
    ],
    layers: [
      { name: "x402", role: "Payment protocol" },
      { name: "4Mica", role: "Credit & clearing" },
      { name: "Yield", role: "Collateral keeps earning" },
      { name: "Settlement", role: "Net positions, on-chain" },
    ],
    agenticPayments: {
      kicker: "Agentic payments",
      title: "Every request is a payment. Not every payment needs the chain.",
      actors: ["Agent", "API", "4Mica core", "Base"],
      flows: [
        {
          id: "x402",
          label: "x402, settled per request",
          steps: [
            {
              from: 0,
              to: 1,
              label: "GET /resource",
              desc: "The agent calls a paid API the way it calls any other.",
            },
            {
              from: 1,
              to: 0,
              label: "402 Payment Required",
              desc: "The API answers with its price and where to pay.",
            },
            {
              from: 0,
              to: 1,
              label: "Retry with a signed transfer",
              desc: "The agent signs a stablecoin transfer and sends the request again.",
            },
            {
              from: 1,
              to: 3,
              label: "Settle the transfer on-chain",
              desc: "Before serving anything, the transfer has to land on-chain.",
            },
            {
              from: 3,
              to: 1,
              label: "Wait for confirmation",
              desc: "Every request waits for a block and pays gas.",
            },
            {
              from: 1,
              to: 0,
              label: "200 OK",
              desc: "Only once the payment is final does the agent get its response.",
            },
            {
              label: "× 55 requests this cycle: 55 on-chain transactions",
              note: true,
              desc: "Repeat it 55 times and you get 55 transactions, 55 gas fees and 55 waits.",
            },
          ],
        },
        {
          id: "mica",
          label: "The same request, cleared by 4Mica",
          steps: [
            {
              from: 0,
              to: 1,
              label: "GET /resource",
              desc: "The agent calls a paid API the way it calls any other.",
            },
            {
              from: 1,
              to: 0,
              label: "402 Payment Required",
              desc: "The API answers with its price, same as x402.",
            },
            {
              from: 0,
              to: 1,
              label: "Retry with a signed guarantee",
              desc: "Instead of moving money, the agent signs a guarantee backed by its collateral.",
            },
            {
              from: 1,
              to: 2,
              label: "Submit the guarantee",
              desc: "Through its facilitator, the API submits the guarantee, and 4Mica core checks that it is backed in full.",
            },
            {
              from: 2,
              to: 1,
              label: "Signed receipt",
              brand: true,
              desc: "Core answers in milliseconds with a signed receipt the API can trust.",
            },
            {
              from: 1,
              to: 0,
              label: "200 OK",
              desc: "The agent gets its response straight away. Nothing has touched the chain.",
            },
            {
              label: "× 55 requests this cycle: nothing on-chain",
              note: true,
              desc: "Repeat it 55 times. Still no transactions, no gas and no waiting.",
            },
            {
              label: "Cycle closes, positions net",
              note: true,
              brand: true,
              desc: "When the cycle closes, what the parties owe each other cancels out. One net position per participant remains.",
            },
            {
              from: 2,
              to: 3,
              label: "One net settlement on-chain",
              brand: true,
              desc: "That one position settles on Base in a single transaction, while the collateral keeps earning yield.",
            },
          ],
        },
      ],
      next: "Click the diagram to continue",
      replay: "Click to replay",
      stats: [
        { from: "55", to: "1", label: "on-chain payments per cycle" },
        { from: "~1 s", to: "ms", label: "to authorise a request" },
        { from: "0%", to: "~5%", label: "gross APY on the collateral" },
      ],
    },
    primitives: [
      {
        name: "x402",
        role: "Payment protocol",
        icon: "ri-global-line",
      },
      {
        name: "Aave",
        role: "Yield layer",
        icon: "ri-plant-line",
      },
      {
        name: "Base",
        role: "Settlement layer",
        icon: "ri-links-line",
      },
    ],
    trustPoints: [
      {
        icon: "ri-lock-line",
        label: "Non-custodial",
        desc: "Collateral sits in the Treasury contract, not in a 4Mica account.",
      },
      {
        icon: "ri-code-s-slash-line",
        label: "Open-source core",
        desc: "Contracts and SDKs are public on GitHub.",
      },
      {
        icon: "ri-rocket-line",
        label: "Mainnet live",
        desc: "Deposit, spend, and earn on Base and Ethereum today.",
      },
    ],
    scenarioLines: {
      x402: [
        {
          label: "Capital locked in wallet",
          value: "$10,000 USDC",
          note: "earns 0%, just sitting there",
        },
        { label: "Yield earned", value: "$0", note: "no yield mechanism" },
        {
          label: "Gas fees paid (1M on-chain txs)",
          value: "+$1,000 USDC",
          note: "~$0.001 × 1,000,000 settlements",
        },
        {
          label: "Time waiting for blocks",
          value: "278 hours",
          note: "1M txs × ~1 s avg block time",
        },
      ],
      mica: [
        {
          label: "Collateral supplied to Aave",
          value: "$10,000 USDC",
          note: "non-custodial · withdraw after a grace period",
        },
        {
          label: "Gross yield over 1 year",
          value: "+$500 USDC",
          note: "assumes ~5% Aave USDC APY · variable · before the protocol's 0.1% cut of yield on Base",
        },
        {
          label: "4Mica fee",
          value: "$50 USDC",
          note: "0.5% of the 10k USDC that settles",
        },
        {
          label: "Gas fees",
          value: "< $1",
          note: "batch + netting · sponsored · $0 for payer",
        },
        {
          label: "Time spent checking signatures",
          value: "2.7 hours",
          note: "10 ms signature check per request",
        },
      ],
    },
    sections: {
      realCostKicker: "The real cost",
      realCostTitle: "Agentic payments break at scale.",
      realCostLead: "1M API calls, 10k USDC volume, 1 year.",
      howItWorksKicker: "How it works",
      howItWorksTitle: "Separate payment authorisation from settlement",
      howItWorksLead:
        "Pay with programmable cryptographic credit. Payment clearing runs off-chain, so thousands of API payments settle in one on-chain transaction.",
      stackKicker: "Architecture",
      stackTitle: "Built in layers, settled once",
      stackLead:
        "Collateral earns at the bottom, credit clears in the middle, and only net positions reach the chain.",
      howItWorksProtocolNote:
        "Same x402 protocol. Same HTTP clients. Works with any facilitator that registers the 4mica-credit scheme.",
      replaceTransactions: "Replace thousands of transactions",
      oneSettlement: "one net settlement per cycle",
      x402Eyebrow: "x402",
      x402Subtitle: "per-transaction settlement",
      micaEyebrow: "With 4Mica",
      micaSubtitle: "credit layer + batch settlement",
      totalCost: "Total cost",
      netCost: "Net cost",
      deltaLead: "Same 1M calls. Same starting capital.",
      saved: "saved",
      reclaimed: "reclaimed",
      faqKicker: "FAQ",
      faqTitle: "Common questions",
      faqSupportPrompt: "Something else on your mind?",
      contactUs: "Contact us",
      blogKicker: "Blog",
      blogTitle: "Latest from the blog",
      blogLead:
        "Engineering notes on x402, credit-backed clearing, and the infrastructure behind agentic payments.",
      blogViewAll: "View all posts",
    },
  },
  sharedContent: {
    sections: {
      ecosystem: {
        kicker: "Ecosystem",
        title: "Built on primitives you already trust",
        lead: "4Mica is not a new protocol stack. It is a credit layer on top of production infrastructure.",
      },
    },
  },
  careers: {
    kicker: "Careers",
    title: "Build with us",
    lead: "We're not actively hiring right now — but we always welcome contributions and collaboration with builders who care about instant, on-chain commerce.",
    getInvolved: [
      {
        title: "Contribute code",
        icon: "ri-git-branch-line",
        desc: "Open a PR or an issue on our repos — every protocol component is open and auditable.",
      },
      {
        title: "Share research",
        icon: "ri-flask-line",
        desc: "Working on payments, cryptography, or credit? We'd love to compare notes.",
      },
      {
        title: "Partner with us",
        icon: "ri-shake-hands-line",
        desc: "Building a service that needs instant settlement? Let's explore an integration.",
      },
    ],
    ctaTitle: "Let's chat",
    ctaLead:
      "If you want to contribute, share research, or explore a partnership, reach out and we'll get back quickly.",
    valuesKicker: "Values",
    valuesTitle: "Our values",
    valuesLead: "The principles that guide how we build and work together.",
    benefitsKicker: "Benefits",
    benefitsTitle: "Perks & benefits",
    benefitsLead:
      "The support and resources to do your best work — wherever in the world you happen to be.",
    values: [
      {
        title: "Relentless",
        icon: "ri-fire-line",
        desc: "We push through hard problems and don't stop until it ships.",
      },
      {
        title: "Open",
        icon: "ri-eye-line",
        desc: "We default to transparency, open standards, and honest feedback.",
      },
      {
        title: "Delightful",
        icon: "ri-sparkling-2-line",
        desc: "We obsess over the details that make every interaction effortless.",
      },
      {
        title: "Unified",
        icon: "ri-team-line",
        desc: "We move as one team with shared goals and shared ownership.",
      },
      {
        title: "Innovative",
        icon: "ri-lightbulb-flash-line",
        desc: "We question defaults and build what doesn't exist yet.",
      },
    ],
    perks: [
      {
        title: "Competitive equity",
        icon: "ri-money-dollar-circle-fill",
        color: "text-purple-400",
        desc: "We pay well and we pay fairly, with transparent compensation practices.",
      },
      {
        title: "Health benefits",
        icon: "ri-heart-pulse-fill",
        color: "text-pink-400",
        desc: "We've got you covered with comprehensive health, dental, and vision plans.",
      },
      {
        title: "Equipment & office",
        icon: "ri-computer-fill",
        color: "text-blue-400",
        desc: "You get a laptop, of course, plus an additional $1,000 USD to upgrade your home office.",
      },
      {
        title: "Flexible time off",
        icon: "ri-time-fill",
        color: "text-green-400",
        desc: "Unlimited PTO and sick leave. When you work, we pay. When you don't work, we still pay.",
      },
      {
        title: "Retirement benefits",
        icon: "ri-bank-fill",
        color: "text-sky-400",
        desc: "We offer retirement support with coverage varying by country.",
      },
      {
        title: "Paid leave",
        icon: "ri-user-fill",
        color: "text-yellow-400",
        desc: "Time off to help you rest, care for loved ones, or welcome a new addition to your family.",
      },
      {
        title: "L&D stipend",
        icon: "ri-book-open-fill",
        color: "text-pink-300",
        desc: "Get $3,000 USD per year towards your professional learning and development.",
      },
      {
        title: "Wellness stipend",
        icon: "ri-settings-4-fill",
        color: "text-orange-500",
        desc: "Get $200 USD a month for a gym membership, new shoes, or the world's largest smoothie.",
      },
    ],
  },
  demo: {
    seo: {
      title: "Demo: An AI Agent Pays Per Call | 4Mica",
      description:
        "Watch an AI agent buy data in one prompt. It sets itself up, the user approves a $1 deposit once, and each call is paid at $0.0001 through 4Mica.",
      keywords: [
        "4Mica demo",
        "AI agent payments demo",
        "agentic payments",
        "pay per call API",
        "x402 demo",
        "payment clearing",
      ],
      imageAlt: "4Mica demo of an AI agent paying per call",
    },
    kicker: "Demo",
    title: "An agent buys data in one prompt",
    lead: "One sentence is all the user types. The agent sets itself up, the user approves a $1 deposit once, and every call after that is paid with a signed guarantee.",
    videoLabel:
      "Screen recording of an AI agent setting up Aligned RPC, a one-time $1 deposit approval, and the agent paying $0.0001 per call",
    steps: [
      {
        title: "Paste one prompt",
        desc: "The agent reads the instructions, installs what it needs and connects itself.",
      },
      {
        title: "Approve a $1 deposit, once",
        desc: "One approval covers the whole session. Whatever is unused can be withdrawn.",
      },
      {
        title: "The agent pays $0.0001 per call",
        desc: "Six paid calls in this session, with no account, no API key and no checkout.",
      },
    ],
    credit: "Recorded with Aligned RPC, which sells to agents through 4Mica.",
    creditLink: "Visit Aligned",
    ctaTitle: "Sell to agents the same way",
    ctaLead:
      "Price an endpoint per call and let agents pay as they go. 4Mica clears every payment and settles the net amount.",
  },
  developers: {
    kicker: "Developers",
    title: "Integrate credit-backed x402 payments",
    lead: "Deposit once, pay per request on credit, and settle net on-chain. Below is the SDK code an agent runs, and what it saves.",
    primaryCta: "Read the docs",
    secondaryCta: "View on GitHub",
    supportedOn: "Live on",
    testnetsLabel: "Testnets:",
    supportedNetworks: {
      base: "Base mainnet",
      ethereum: "Ethereum mainnet",
      baseSepolia: "Base Sepolia",
      ethereumSepolia: "Ethereum Sepolia",
    },
    facilitatorsLabel: "Hosted facilitators:",
    facilitators: {
      mainnet: "payment.4mica.io for both mainnets",
      testnet: "testnet.payment.4mica.io for both testnets",
    },
    cliNote:
      "Prefer a terminal? The 4mica CLI deposits, pays, and settles from the command line.",
    cliCta: "CLI docs",
  },
  pricing: {
    seo: {
      title: "Pricing for x402 API Payments | 4Mica",
      description:
        "4Mica costs 0.5% of net settled volume, and less at scale. Build free on testnets, pay only when a cycle settles, and keep the yield your collateral earns.",
      keywords: [
        "4Mica pricing",
        "x402 pricing",
        "x402 fees",
        "API payments",
        "stablecoin payments",
        "usage-based pricing",
        "payment credit",
        "settlement infrastructure",
      ],
      imageAlt: "4Mica pricing for x402 API payments",
    },
    kicker: "Pricing",
    title: "0.5% of what settles",
    lead: "You are not charged per request, per retry, or per guarantee that never settles. Build free on testnets, pay when a cycle settles on mainnet, and keep the yield your collateral earns.",
    collateralNote:
      "Your collateral sits in the Treasury contract, not in a 4Mica account, and stablecoins keep earning while they back payments.",

    cta: {
      primary: "Start building",
      secondary: "Talk to our team",
      note: "Free on testnets. Your rate drops as your volume grows.",
    },

    audience: {
      kicker: "Who this is for",
      title: "Who pays the rate",
      lead: "Whoever holds the clearing relationship with 4Mica pays the rate.",
      primaryBadge: "Primary",
      cards: [
        {
          icon: "ri-cloud-line",
          label: "Facilitators",
          primary: true,
          title: "You clear the volume",
          desc: "Every seller behind your endpoint nets into your cycles. You pay the rate on what settles, and the gas you sponsor is per cycle instead of per call.",
          driver: "0.5% of net settled volume · gas per cycle",
          href: "/solutions/facilitators",
        },
        {
          icon: "ri-plug-line",
          label: "API providers",
          title: "You set the price",
          desc: "Charge what you like per request and get paid in stablecoins each cycle. Clear directly and you pay the rate. Clear through a facilitator and they pay it.",
          driver: "0.5% of what you clear directly",
          href: "/solutions/api-providers",
        },
        {
          icon: "ri-flow-chart",
          label: "Agent frameworks",
          title: "You fund the credit",
          desc: "Post the collateral and set each agent's limits. You pay the rate only when you hold the clearing relationship yourself; otherwise the facilitator or provider your agents pay through does.",
          driver: "Collateral you post",
          href: "/solutions/agent-frameworks",
        },
      ],
      agentsNote:
        "Agents never pay the fee. An agent spends against its operator's collateral, inside the limits the operator sets, and the fee goes to whoever holds the clearing relationship.",
    },

    model: {
      kicker: "How it works",
      title: "Four things decide what you pay",
      lead: "Only one of them is a fee.",
      cards: [
        {
          icon: "ri-flask-line",
          title: "Build for free",
          desc: "Use the full SDK, facilitator, and testnets at no cost. Nothing meters until you settle on mainnet.",
        },
        {
          icon: "ri-percent-line",
          title: "Pay 0.5% of what settles",
          desc: "Your rate applies to the volume a cycle settles, not to the requests you authorise. Retries and rejected guarantees cost nothing.",
        },
        {
          icon: "ri-gas-station-line",
          title: "Gas once per cycle, not per call",
          desc: "Authorisation stays off-chain, so only cycle settlement reaches the chain. The hosted facilitator sponsors that gas, and doubling your traffic does not double the writes.",
        },
        {
          icon: "ri-seedling-line",
          title: "Keep the yield",
          desc: "Your stablecoin collateral earns while it backs open guarantees, and that yield accrues to your position, net of a protocol yield fee where one is set.",
        },
      ],
    },

    fee: {
      kicker: "The fee",
      title: "How we calculate the fee",
      lead: "One calculation, once per cycle.",
      formula: "fee = net settled volume × your rate",
      steps: [
        {
          order: "01",
          title: "Guarantees stack up",
          desc: "Each authorised request adds a signed guarantee to the open cycle. You pay nothing and nothing touches the chain.",
        },
        {
          order: "02",
          title: "The cycle nets",
          desc: "When the cycle closes, what you owe and what you are owed across all your counterparties cancels out. One net position remains.",
        },
        {
          order: "03",
          title: "Your rate applies",
          desc: "We apply your rate to that net figure and commit the settlement on-chain, with every guarantee still on record.",
        },
      ],
      notes: [
        "Netting shrinks the fee base. Offsetting flows cancel before anything moves.",
        "0.5% is the standard rate. Lower rates are agreed by volume, and we confirm your rate in writing before you go live.",
        "Network gas is separate from the fee. The hosted facilitator sponsors it for deposits, withdrawals, and cycle settlement.",
      ],
    },

    calculator: {
      kicker: "Calculator",
      title: "Check the maths against your volume",
      lead: "Set your own numbers. The baseline is settling every x402 request on-chain, which is what per-request payment costs today.",
      baselineLabel: "One settlement per request",
      micaLabel: "With 4Mica",
      inputs: {
        requests: "Paid requests per month",
        price: "Average price per request",
        cadence: "Settlement cadence (daily by default)",
        rate: "Your rate",
        gas: "Gas per on-chain settlement",
        collateral: "Collateral deposited",
        apy: "Gross collateral yield (APY)",
      },
      cadenceOptions: {
        monthly: "Monthly",
        weekly: "Weekly",
        daily: "Daily",
        hourly: "Hourly",
      },
      rows: {
        volume: "Payment volume",
        onchain: "On-chain settlements",
        gas: "Network gas",
        fee: "Fee on net settled volume",
        yield: "Yield on collateral",
        total: "Net monthly cost",
      },
      results: {
        savingTitle: "Saved per month",
        savingNegative: "At this volume, per-request settlement is cheaper",
        savingNegativeHint:
          "Raise the volume or lengthen the cadence to find the crossover.",
        txAvoided: "Transactions avoided",
        reduction: "Lower settlement cost",
        breakeven: "Break-even volume",
      },
      disclaimer:
        "Illustrative, not a quote. It assumes none of your volume nets out, so the fee applies to all of it; offsetting flows lower it. The cadence is set per deployment, not per customer: core's default cycle is 24 hours, and a dedicated deployment can run its own. Gas moves with the chain, yield is variable, and we confirm your rate before you go live.",
    },

    facilitators: {
      kicker: "Facilitators first",
      title: "Settle in cycles, not per request",
      lead: "Settle every request on-chain and you pay for every call. Settle in cycles and you pay for cycles.",
      example: {
        title: "One cycle, one net position",
        outgoing: "You owe",
        outgoingValue: "$40,000",
        incoming: "You are owed",
        incomingValue: "$27,000",
        net: "One payment settles",
        netValue: "$13,000",
        note: "Two totals, one movement. Your rate applies to the $13,000 that settles, not the $67,000 that changed hands. Netting changes what moves, not what is recorded — every guarantee stays auditable.",
      },
      points: [
        {
          icon: "ri-git-merge-line",
          title: "Gas tracks cycles, not calls",
          desc: "Double the requests through your facilitator and your settlement cost stays the same. The cycle sets the number of writes, and cycles run every 24 hours by default.",
        },
        {
          icon: "ri-scales-3-line",
          title: "Offsetting flows cancel",
          desc: "When the parties behind your endpoint pay each other, those obligations net out before anything settles. Your fee base shrinks with them.",
        },
        {
          icon: "ri-server-line",
          title: "No clearing stack to run",
          desc: "Add a scheme instead of building collateral accounting, netting, and settlement infrastructure yourself.",
        },
      ],
    },

    yieldSection: {
      kicker: "Yield",
      title: "Your collateral earns while it works",
      lead: "Backing payments does not mean sitting idle.",
      points: [
        {
          icon: "ri-bank-line",
          title: "Supplied to Aave",
          desc: "Stablecoin collateral sits in the Treasury contract, which supplies a pool with a yield strategy to Aave v3. On Base that is the USDC pool. ETH collateral, and a pool without a strategy, earn nothing.",
        },
        {
          icon: "ri-lock-unlock-line",
          title: "Earns while reserved",
          desc: "Reserving capacity for a guarantee locks the capacity, not the accrual. Your stablecoin keeps earning through the cycle.",
        },
        {
          icon: "ri-user-star-line",
          title: "The yield is yours",
          desc: "Yield accrues to your collateral position, net of a protocol yield fee where one is set, not to the seller you pay. It offsets the cost of holding the capital.",
        },
        {
          icon: "ri-error-warning-line",
          title: "Variable, not guaranteed",
          desc: "Supply rates move with the market, and your principal carries smart-contract, depeg, and liquidity risk. Check the deployment before you deposit.",
        },
      ],
    },

    volume: {
      kicker: "Large volume",
      title: "Your rate drops as you grow",
      lead: "Facilitators, marketplaces, and networks settling at scale get an individual rate rather than the standard 0.5%.",
      points: [
        "A rate below 0.5%, stepping down as your settled volume grows",
        "A lower rate in exchange for a volume commitment",
        "Agreed yield terms on the collateral you post",
        "A dedicated deployment, with its own settlement cadence and cycle windows",
        "Dedicated support, custom SLAs, and a security review",
      ],
      cta: "Talk about volume pricing",
    },

    faqKicker: "FAQ",
    faqTitle: "Questions about the fee",
    faqs: [
      {
        question: "What does 4Mica cost?",
        answer:
          "0.5% of the net volume that settles in a cycle. Testnets are free, and lower rates are agreed as your settled volume grows. Network gas is separate, and the hosted facilitator sponsors it.",
      },
      {
        question: "Who pays the fee?",
        answer:
          "Whoever holds the clearing relationship with 4Mica: the facilitator for volume routed through their endpoint, or the provider clearing directly. We put it in writing before you go live. Agents never carry it.",
      },
      {
        question: "Am I charged per request?",
        answer:
          "No. Authorising a request happens off-chain, with no gas and no fee. Your rate applies to the net volume that settles when a cycle closes.",
      },
      {
        question: "What if a cycle nets to zero?",
        answer:
          "Nothing settles, so you pay nothing. That is the point of netting.",
      },
      {
        question: "Who pays the gas?",
        answer:
          "The hosted facilitator does, for ERC-20 deposits, withdrawals, and cycle payments and claims on the networks it serves. You pay gas yourself when you deposit native ETH, choose the self-funded route, or run your own facilitator. Either way settlement happens once per cycle, so gas stops scaling with your traffic.",
      },
      {
        question: "Does yield reduce my fee?",
        answer:
          "No, they are separate. Yield accrues to your stablecoin collateral and offsets the cost of holding capital. The fee applies to net settled volume. The calculator shows both, so you can see the net.",
      },
      {
        question: "Is there a free tier for production?",
        answer:
          "Testnets are free and unmetered. Mainnet volume is priced. If you are still validating, we would rather agree a small initial arrangement than have you rebuild later.",
      },
    ],

    includedKicker: "Included",
    includedTitle: "Every integration gets the same rails",
    includedLead:
      "Your rate changes with volume. The payment model does not — the same rails run from your first sandbox request to production.",
    included: [
      {
        icon: "ri-bank-line",
        title: "Non-custodial collateral",
        desc: "Your collateral stays in the Treasury contract and backs your open obligations.",
      },
      {
        icon: "ri-exchange-dollar-line",
        title: "Batched settlement",
        desc: "Thousands of off-chain guarantees collapse into one on-chain settlement.",
      },
      {
        icon: "ri-seedling-line",
        title: "Yield-aware design",
        desc: "Supported collateral earns while it backs credit-based payments.",
      },
      {
        icon: "ri-code-box-line",
        title: "SDK-first integration",
        desc: "TypeScript, Python, and Rust SDKs and a CLI over x402-compatible HTTP flows.",
      },
    ],
  },
  about: {
    kicker: "Company",
    title: "Our mission",
    whyWeExist: "Why we exist",
    missionStrong:
      "4Mica is a lightweight overlay that enables services to extend cryptographically backed lines of credit, starting on Base.",
    missionBody:
      "Acting as a credit layer for instant, low-friction settlements and guaranteed fair exchange, 4Mica fixes Web3's inefficient pre-funded model and makes programmable credit accessible to all.",
    companyInfoTitle: "Company information",
    founderTitle: "A few words from our CEO and CTO",
    founderLead: "Why we started 4Mica and what we believe in.",
    founderQuote:
      "We started 4Mica to make programmable credit effortless. Just like APIs connect the web, we believe value should flow with the same clarity between agents.",
    careersTitle:
      "Help us build the payment infrastructure for the agentic economy",
    highlights: [
      {
        title: "Credit-backed UX",
        icon: "ri-bank-card-line",
        description:
          "Agents pay on credit against collateral, so no one prefunds a balance for every API call.",
      },
      {
        title: "Guaranteed settlement",
        icon: "ri-shield-check-line",
        description:
          "Signed guarantee receipts and collateral-backed settlement keep every payment auditable and recoverable.",
      },
      {
        title: "Live on Base and Ethereum",
        icon: "ri-links-line",
        description:
          "Production runs on Base mainnet and Ethereum mainnet, with Base Sepolia and Ethereum Sepolia for testing.",
      },
      {
        title: "Built for production",
        icon: "ri-rocket-2-line",
        description:
          "SDKs, clear failure modes, and operational tooling from day one.",
      },
    ],
    companyInfo: [
      {
        label: "Focus",
        icon: "ri-focus-3-line",
        value: "Credit-backed payment rails",
      },
      {
        label: "Core product",
        icon: "ri-stack-line",
        value: "Guarantees, settlement cycles, settlement APIs",
      },
      {
        label: "Integrations",
        icon: "ri-plug-line",
        value: "SDKs, x402 facilitator, on-chain contracts",
      },
      {
        label: "Status",
        icon: "ri-pulse-line",
        value: "Live on Base and Ethereum mainnet",
      },
    ],
    roadmap: {
      kicker: "Roadmap",
      title: "Product roadmap",
      lead: "Our journey to transform Web3 commerce.",
      pathTitle: "Roadmap path",
      milestones: [
        {
          quarter: "Q2 2025",
          title: "PoC release",
          description:
            "Initial proof of concept with basic transaction capabilities and single-chain support",
          done: true,
        },
        {
          quarter: "Q3 2025",
          title: "Alpha release",
          description:
            "Alpha release with credit capabilities for agents and APIs",
          done: true,
        },
        {
          quarter: "Q4 2025",
          title: "Ecosystem partnerships",
          description: "First protocols and networks start building with 4Mica",
          done: true,
        },
        {
          quarter: "Q1 2026",
          title: "Beta release",
          description: "Beta release of credit-backed x402 payments on testnet",
          done: true,
        },
        {
          quarter: "Q4 2026",
          title: "Mainnet launch",
          description:
            "4Mica v2 live on Base mainnet, with net settlement and gasless payments",
          done: true,
        },
        {
          quarter: "Ongoing",
          title: "Regulatory compliance",
          description: "Work towards compliance with financial regulations",
          done: false,
        },
        {
          quarter: "2027",
          title: "Multi-chain expansion",
          description:
            "More networks, cross-chain credit, and off-ramping to fiat",
          done: false,
        },
      ],
    },
  },
  team: {
    kicker: "Team",
    title: "Meet the team",
    lead: "4Mica is led by founders who have shipped payment infrastructure across finance, AI, and cryptography. We are focused on bringing production-grade credit rails to Web3 commerce.",
    howWeWorkTitle: "How we work",
    howWeWorkLead:
      "We build with a security-first mindset and keep every protocol component auditable. The team ships with a focus on production reliability, clear integration paths, and measurable outcomes for partners.",
    readMission: "Read our mission",
    openRolesTitle: "Help us build the future of agentic commerce",
    galleryKicker: "Culture",
    galleryTitle: "Life at 4Mica",
    galleryLead:
      "We're builders from all corners of the world who care deeply about our work, but we also know when to step back and enjoy life. Some of our best ideas come when we're not staring at screens.",
    gallery: [
      {
        src: "/team/team_2.avif",
        alt: "The 4Mica team and fellow builders gathered outside the Base Batches venue.",
        width: 1600,
        height: 1200,
      },
      {
        src: "/team/team_3.avif",
        alt: "Two 4Mica teammates at a Base community event.",
        width: 1200,
        height: 1600,
      },
      {
        src: "/team/team_1.avif",
        alt: "A 4Mica founder presenting the protocol on stage at Base Batches.",
        width: 1600,
        height: 890,
      },
      {
        src: "/team/team_4.avif",
        alt: "Two teammates in front of a fountain on a team offsite.",
        width: 1200,
        height: 1600,
      },
      {
        src: "/team/team_5.avif",
        alt: "A teammate in front of a wall of brightly coloured lava lamps.",
        width: 1600,
        height: 1200,
      },
      {
        src: "/team/team_6.avif",
        alt: "A teammate out in a snowy city street during a winter conference trip.",
        width: 960,
        height: 1280,
      },
    ],
  },
  legal: {
    defaultKicker: "Legal",
    lastUpdated: "Last updated:",
  },
  blog: {
    heading: "The 4Mica blog: x402, agentic payments, and settlement",
    allArticles: "All articles",
    minRead: "min read",
    empty: "No posts yet — check back soon.",
    emptyCategory: "No posts in this category yet.",
    backToBlog: "All posts",
    readPost: "Read post",
  },
  seo: {
    home: {
      title: "4Mica | x402 Credit and Clearing Layer for Agent Payments",
      description:
        "4Mica is the credit and clearing layer for x402: AI agents pay for APIs with stablecoin-backed credit, clear requests instantly, and settle net on-chain.",
      keywords: [
        "4Mica",
        "x402",
        "x402 credit layer",
        "agentic payments",
        "agentic commerce",
        "payment clearing",
        "settlement infrastructure",
        "payment credit",
        "API payments",
        "stablecoin payments",
        "AI agent payments",
      ],
      imageAlt: "4Mica x402 credit and clearing layer for agentic payments",
    },
    careers: {
      title: "Careers | Build x402 Settlement Infrastructure | 4Mica",
      description:
        "Explore collaboration and contribution opportunities with 4Mica as we build credit-backed payment infrastructure for Web3 commerce.",
      keywords: [
        "4Mica careers",
        "open source contribution",
        "payment infrastructure",
        "blockchain engineering",
        "open source collaboration",
      ],
      imageAlt: "4Mica careers",
    },
    developers: {
      title: "Developers: x402 Credit and Clearing in Code | 4Mica",
      description:
        "See the SDK calls behind 4Mica: deposit collateral once, sign guarantees per request, net positions each cycle, and settle once on-chain.",
      keywords: [
        "4Mica SDK",
        "x402 developers",
        "x402 integration",
        "agent payments SDK",
        "guarantee receipts",
        "net settlement",
      ],
      imageAlt: "4Mica developers: x402 credit and clearing in code",
    },
    partners: {
      title: "x402 Facilitator and Integration Partners | 4Mica",
      description:
        "Partner with 4Mica: integrate credit-backed x402 payments, run facilitator infrastructure on the clearing layer, or refer the teams building agentic commerce.",
      keywords: [
        "4Mica partners",
        "x402 facilitators",
        "facilitator infrastructure",
        "x402 integration",
        "agentic payments",
        "settlement infrastructure",
        "partner program",
        "referral partner",
      ],
      imageAlt: "4Mica x402 facilitator and integration partner program",
    },
    blog: {
      title: "Blog | x402 and Agentic Payments | 4Mica",
      description:
        "Engineering deep dives on x402, payment clearing, credit-backed settlement, and the infrastructure behind agentic commerce, from the team building 4Mica.",
      keywords: [
        "4Mica blog",
        "x402",
        "agentic payments",
        "payment clearing",
        "settlement infrastructure",
        "payment credit",
        "engineering blog",
      ],
      imageAlt: "4Mica blog on x402 and agentic payments",
    },
  },
} as const;

export type EnglishMessages = typeof en;
