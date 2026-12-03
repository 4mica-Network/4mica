import Footer from "@components/Footer";
import Header from "@components/Header";
import JsonLd from "@components/JsonLd";
import ShinyHoverBorder from "@components/ShinyHoverBorder";
import { metaFor } from "@seo/pages";
import { pageSchema } from "@seo/structuredData";
import Image from "next/image";

export const metadata = metaFor("/solution");

const PROBLEM_POINTS = [
  "Centralized trust",
  "Fragmented liquidity",
  "Locked capital (capital inefficiency)",
  "UX & regulatory friction",
];

const SOLUTION_FEATURES = [
  {
    title: "Line of credit",
    icon: "ri-bank-card-line",
    desc: "Enables cryptographically-backed lines of credit.",
  },
  {
    title: "Instant payments",
    icon: "ri-flashlight-line",
    desc: "One yield-generating deposit backs thousands of instant micro-payments.",
  },
  {
    title: "Conditional payments",
    icon: "ri-settings-3-line",
    desc: "A validated guarantee pays only if the validator you name approves before its deadline.",
  },
  {
    title: "Enforced settlement",
    icon: "ri-shield-check-line",
    desc: "Net positions settle through the ClearingHouse contract on Base, and a missed payment is taken from the debtor's collateral.",
  },
  {
    title: "Flexible integration",
    icon: "ri-puzzle-line",
    desc: "Composable across any service that accepts crypto.",
  },
  {
    title: "Multi-platform support",
    icon: "ri-links-line",
    desc: "Payment infrastructure for APIs, agents, and on-chain services.",
  },
];

const ARCHITECTURE_STEPS = [
  {
    title: "Collateral",
    icon: "ri-safe-line",
    desc: "Deposit into a yield-generating vault.",
  },
  {
    title: "Line of credit",
    icon: "ri-bank-card-line",
    desc: "Instant access to the service.",
  },
  {
    title: "Instant value-exchange",
    icon: "ri-flashlight-line",
    desc: "Collateral-backed payment guarantees.",
  },
  {
    title: "Settlement on Base",
    icon: "ri-shield-check-line",
    desc: "One net payment per cycle, enforced on-chain.",
  },
];

const CONFIG_CARDS = [
  {
    title: "Validation deadlines",
    icon: "ri-time-line",
    desc: "A validated guarantee is cancelled if no approval arrives in time.",
  },
  {
    title: "Full backing",
    icon: "ri-percent-line",
    desc: "Core accepts a guarantee only when it is backed in full.",
  },
  {
    title: "Spend limits",
    icon: "ri-shield-line",
    desc: "Cap each payment, the running total, and the sellers an agent pays.",
  },
];

export default function SolutionPage() {
  return (
    <div className="min-h-screen">
      <JsonLd data={pageSchema([{ name: "Solution", path: "/solution" }])} />
      <Header />
      <div className="pt-36 pb-20">
        <section className="w-full">
          <div className="mx-auto max-w-3xl text-center">
            <p className="section-kicker">Solution</p>
            <h1 className="section-title text-balance font-normal">
              Credit-backed, capital-efficient, and instant payments for any
              service — web3 or traditional.
            </h1>
            <p className="section-lead mx-auto max-w-2xl">
              4Mica is the payment clearing and settlement infrastructure behind
              x402: agents and APIs pay on credit, a facilitator that registers
              the 4mica-credit scheme verifies the request, and balances settle
              net in stablecoins.
            </p>
          </div>

          <div className="mt-14 overflow-hidden rounded-md border border-overlay/10">
            <div className="grid lg:grid-cols-2 lg:divide-x lg:divide-overlay/10">
              <div className="group relative border-overlay/10 border-b bg-surface p-8 transition-colors duration-500 hover:bg-surface-solid sm:p-10 lg:border-b-0">
                <ShinyHoverBorder radiusClass="rounded-none" />
                <div className="relative z-10">
                  <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-overlay/10 bg-overlay/5 px-3 py-1 text-md text-red-300 uppercase tracking-widest">
                    <i className="ri-error-warning-line" />
                    Problem
                  </div>
                  <p className="text-ink-body text-lg leading-relaxed">
                    Any service deployed on web3 rails lacks a
                    capital-efficient, cheap, and non-custodial way to pay in
                    real time.
                  </p>
                  <p className="mt-6 font-semibold text-ink-strong">
                    Current workarounds lead to:
                  </p>
                  <ul className="mt-3 space-y-3">
                    {PROBLEM_POINTS.map((point) => (
                      <li
                        key={point}
                        className="flex items-center gap-3 text-ink-muted"
                      >
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-400" />
                        {point}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-6 text-ink-body leading-relaxed">
                    The result: per-task billing is nearly impossible at scale —
                    slowing adoption.
                  </p>
                </div>
              </div>

              <div className="group relative bg-surface p-8 transition-colors duration-500 hover:bg-surface-solid sm:p-10">
                <ShinyHoverBorder radiusClass="rounded-none" />
                <div className="relative z-10">
                  <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-overlay/10 bg-overlay/5 px-3 py-1 text-ink-muted text-md uppercase tracking-widest">
                    <i className="ri-lightbulb-line text-ink-strong" />
                    Case study · API monetization
                  </div>
                  <Image
                    src="/assets/aligned_layer_logo.png"
                    alt="Aligned Layer logo — 4Mica API monetization case study"
                    width={320}
                    height={120}
                    className="mb-6 h-12 w-auto object-contain opacity-90"
                  />
                  <ul className="space-y-4 text-ink-muted text-lg">
                    <li className="flex items-start gap-3">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-overlay/40" />
                      Aligned offers ultra-cheap verification costs.
                    </li>
                    <li className="flex flex-wrap items-baseline gap-2">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 self-center rounded-full bg-overlay/40" />
                      Aligned cost{" "}
                      <span className="font-bold text-ink-strong text-xl">
                        $0.019
                      </span>{" "}
                      vs payment gas fee{" "}
                      <span className="font-bold text-red-400 text-xl">
                        $0.14
                      </span>
                    </li>
                    <li className="flex items-start gap-3">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-overlay/40" />
                      Gas fees are more than 7× the service cost.
                    </li>
                    <li className="flex items-start gap-3">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-overlay/40" />
                      Payment limitations prevent scaling.
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-24">
            <div className="mx-auto max-w-2xl text-center">
              <p className="section-kicker">How it works</p>
              <h2 className="section-title font-normal">
                The 4Mica clearing and settlement layer
              </h2>
            </div>

            <div className="mt-12 overflow-hidden rounded-md border border-overlay/10">
              <div className="grid sm:grid-cols-2 lg:grid-cols-3">
                {SOLUTION_FEATURES.map((feature, i) => (
                  <div
                    key={feature.title}
                    className={`group relative border-overlay/10 bg-surface p-6 transition-colors duration-500 hover:bg-surface-solid sm:p-8 ${
                      i > 0 ? "border-t" : ""
                    } ${i < 2 ? "sm:border-t-0" : ""} ${
                      i % 2 === 1 ? "sm:border-l" : ""
                    } ${i % 3 === 0 ? "lg:border-l-0" : "lg:border-l"} ${
                      i < 3 ? "lg:border-t-0" : "lg:border-t"
                    }`}
                  >
                    <ShinyHoverBorder radiusClass="rounded-none" />
                    <div className="relative z-10">
                      <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-md border border-overlay/10 bg-overlay/5 text-2xl text-ink-strong">
                        <i className={feature.icon} />
                      </div>
                      <h3 className="font-semibold text-ink-strong text-xl">
                        {feature.title}
                      </h3>
                      <p className="mt-3 text-ink-muted text-md leading-relaxed">
                        {feature.desc}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-24">
            <div className="mx-auto max-w-2xl text-center">
              <p className="section-kicker">Architecture</p>
              <h2 className="section-title font-normal">
                Collateral to settlement
              </h2>
            </div>

            <div className="mt-12 overflow-hidden rounded-md border border-overlay/10">
              <div className="divide-y divide-overlay/10">
                <div className="grid divide-y divide-overlay/10 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
                  {ARCHITECTURE_STEPS.map((step, i) => (
                    <div
                      key={step.title}
                      className="group relative bg-surface p-6 transition-colors duration-500 hover:bg-surface-solid sm:p-8"
                    >
                      <ShinyHoverBorder radiusClass="rounded-none" />
                      <div className="relative z-10">
                        <div className="mb-4 flex items-center gap-3">
                          <span className="flex h-10 w-10 items-center justify-center rounded-md border border-overlay/10 bg-overlay/5 text-ink-strong text-xl">
                            <i className={step.icon} />
                          </span>
                          <span className="font-medium text-ink-strong/30 text-md">
                            0{i + 1}
                          </span>
                        </div>
                        <h3 className="font-semibold text-ink-strong text-lg">
                          {step.title}
                        </h3>
                        <p className="mt-2 text-ink-muted text-md leading-relaxed">
                          {step.desc}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="grid divide-y divide-overlay/10 lg:grid-cols-3 lg:divide-x lg:divide-y-0">
                  {CONFIG_CARDS.map((card) => (
                    <div
                      key={card.title}
                      className="group relative bg-surface p-6 transition-colors duration-500 hover:bg-surface-solid sm:p-8"
                    >
                      <ShinyHoverBorder radiusClass="rounded-none" />
                      <div className="relative z-10 flex items-start gap-4">
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-overlay/10 bg-overlay/5 text-ink-strong text-xl">
                          <i className={card.icon} />
                        </span>
                        <div>
                          <h3 className="font-semibold text-ink-strong text-md">
                            {card.title}
                          </h3>
                          <p className="mt-1 text-ink-muted text-md leading-relaxed">
                            {card.desc}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="mx-auto mt-20 max-w-3xl text-center">
            <p className="text-ink-body text-xl italic leading-relaxed sm:text-2xl">
              &ldquo;4Mica is building the missing payment primitive that makes
              on-chain services commercially viable.&rdquo;
            </p>
          </div>
        </section>
      </div>
      <Footer />
    </div>
  );
}
