import { links } from "@4mica/url";
import { messages } from "@/i18n";

export const FAQS = messages.home.faqs;

export const STEPS = messages.home.steps;

export const PRIMITIVES = messages.home.primitives;

export const PARTNERS = [
  {
    name: "Aligned Layer",
    logo: "/assets/aligned_layer_logo.png",
    href: links.partner.alignedLayer,
  },
  {
    name: "ChaosChain",
    logo: "/assets/chaos_chain_logo.svg",
    href: links.partner.chaosChain,
    invertOnLight: true,
  },
  {
    name: "Wachai",
    logo: "/assets/wachai.png",
    href: links.partner.wachai,
    invertOnLight: true,
  },
  {
    name: "ClawCash",
    logo: "/assets/claw-cash.png",
    href: links.partner.clawCash,
    invertOnDark: true,
  },
  {
    name: "Lambda Class",
    logo: "/assets/lambda-class.png",
    href: links.partner.lambdaClass,
    invertOnDark: true,
  },
];

export const TRUST_POINTS = messages.home.trustPoints;

export const SCENARIO = {
  capital: 10_000,
  settledVolume: 10_000,
  feeRate: 0.005,
  gasCostX402: 1_000,
  x402LatencyHours: 278,
  micaLatencyHours: 2.7,
  yieldRate: 0.05,
};

const micaYield = SCENARIO.capital * SCENARIO.yieldRate;

const micaFee = SCENARIO.settledVolume * SCENARIO.feeRate;

export const x402Lines = [
  {
    label: messages.home.scenarioLines.x402[0].label,
    value: `$${SCENARIO.capital.toLocaleString()} USDC`,
    note: messages.home.scenarioLines.x402[0].note,
  },
  {
    label: messages.home.scenarioLines.x402[1].label,
    value: messages.home.scenarioLines.x402[1].value,
    note: messages.home.scenarioLines.x402[1].note,
  },
  {
    label: messages.home.scenarioLines.x402[2].label,
    value: `+$${SCENARIO.gasCostX402.toLocaleString()} USDC`,
    note: messages.home.scenarioLines.x402[2].note,
  },
  {
    label: messages.home.scenarioLines.x402[3].label,
    value: `${SCENARIO.x402LatencyHours} hours`,
    note: messages.home.scenarioLines.x402[3].note,
  },
];

export const micaLines = [
  {
    label: messages.home.scenarioLines.mica[0].label,
    value: `$${SCENARIO.capital.toLocaleString()} USDC`,
    note: messages.home.scenarioLines.mica[0].note,
  },
  {
    label: messages.home.scenarioLines.mica[1].label,
    value: `+$${micaYield.toLocaleString()} USDC`,
    note: messages.home.scenarioLines.mica[1].note,
  },
  {
    label: messages.home.scenarioLines.mica[2].label,
    value: `$${micaFee.toLocaleString()} USDC`,
    note: messages.home.scenarioLines.mica[2].note,
  },
  {
    label: messages.home.scenarioLines.mica[3].label,
    value: messages.home.scenarioLines.mica[3].value,
    note: messages.home.scenarioLines.mica[3].note,
  },
  {
    label: messages.home.scenarioLines.mica[4].label,
    value: `${SCENARIO.micaLatencyHours} hours`,
    note: messages.home.scenarioLines.mica[4].note,
  },
];

export const x402Total = SCENARIO.capital + SCENARIO.gasCostX402;

export const micaNet = SCENARIO.capital - micaYield + micaFee;

export const netDelta = x402Total - micaNet;
