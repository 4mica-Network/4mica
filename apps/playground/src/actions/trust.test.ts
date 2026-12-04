import { beforeEach, describe, expect, it, vi } from "vitest";

const { prisma, tx, getViewer, hasSettledPayment } = vi.hoisted(() => {
  const tx = { report: { findFirst: vi.fn(), create: vi.fn() } };
  return {
    tx,
    getViewer: vi.fn(),
    hasSettledPayment: vi.fn(),
    prisma: {
      apiListing: { findFirst: vi.fn() },
      agent: { findFirst: vi.fn() },
      review: { upsert: vi.fn() },
      $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
    },
  };
});

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), updateTag: vi.fn() }));
vi.mock("@/services/db", () => ({ prisma }));
vi.mock("@/services/trust", () => ({
  hasSettledPayment,
  targetOf: (kind: string, id: string) =>
    kind === "listing" ? { listingId: id } : { agentId: id },
}));
vi.mock("@/services/viewer", () => ({ getViewer }));
vi.mock("@/services/writeLimit", () => ({
  allowWrite: vi.fn().mockResolvedValue(true),
}));

const { fileReport, submitReview } = await import("./trust");
const { PAYABLE_AGENT, PAYABLE_LISTING } = await import("@/services/payable");

const ORG_ID = "019fce62-0000-7000-8000-00000000000b";
const OTHER_ORG_ID = "019fce62-0000-7000-8000-00000000000c";

const resource = (kind: "listing" | "agent", username = "ada") => ({
  kind,
  id: "019fce62-0000-7000-8000-000000000000",
  username,
  ref: "weather",
});

const viewerIn = (...organizationIds: string[]) => ({
  id: "019fce62-0000-7000-8000-000000000002",
  username: "grace",
  name: "Grace",
  avatarUrl: null,
  organizationIds,
});

const incompleteTarget = {
  organizationId: ORG_ID,
  slug: "weather",
  organization: { handle: "ada" },
};

beforeEach(() => {
  vi.clearAllMocks();
  getViewer.mockResolvedValue(viewerIn(OTHER_ORG_ID));
  hasSettledPayment.mockResolvedValue(true);
  prisma.apiListing.findFirst.mockResolvedValue(incompleteTarget);
  prisma.agent.findFirst.mockResolvedValue(incompleteTarget);
  prisma.review.upsert.mockResolvedValue({});
  tx.report.findFirst.mockResolvedValue(null);
  tx.report.create.mockResolvedValue({});
});

describe.each([
  ["listing", prisma.apiListing, PAYABLE_LISTING],
  ["agent", prisma.agent, PAYABLE_AGENT],
] as const)("a %s that becomes incomplete", (kind, model, complete) => {
  const lookup = () =>
    (model.findFirst.mock.calls[0]?.[0] as { where: Record<string, unknown> })
      .where;

  it("can still be reported", async () => {
    expect(await fileReport(resource(kind), { reason: "SPAM" })).toEqual({
      ok: true,
    });

    expect(tx.report.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        reporterId: viewerIn().id,
        reason: "SPAM",
      }),
    });
    for (const field of Object.keys(complete)) {
      expect(lookup()).not.toHaveProperty(field);
    }
  });

  it("can still be reviewed", async () => {
    expect(await submitReview(resource(kind), { rating: 1 })).toEqual({
      ok: true,
    });

    expect(prisma.review.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          authorId: viewerIn().id,
          rating: 1,
          verifiedPurchase: true,
        }),
      }),
    );
    for (const field of Object.keys(complete)) {
      expect(lookup()).not.toHaveProperty(field);
    }
  });

  it("still cannot be reviewed once it is private", async () => {
    model.findFirst.mockResolvedValue(null);

    expect(await submitReview(resource(kind), { rating: 1 })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(lookup()).toMatchObject({
      visibility: { in: ["PUBLIC", "UNLISTED"] },
    });
    expect(prisma.review.upsert).not.toHaveBeenCalled();
  });
});

describe("trust actions on an organization's resource", () => {
  const listing = resource("listing", "difference-labs");

  beforeEach(() => {
    hasSettledPayment.mockResolvedValue(false);
    prisma.apiListing.findFirst.mockResolvedValue({
      organizationId: ORG_ID,
      slug: "weather",
      organization: { handle: "difference-labs" },
    });
  });

  it("refuses a review or report from a member of the owning organization", async () => {
    getViewer.mockResolvedValue(viewerIn(OTHER_ORG_ID, ORG_ID));

    expect(await submitReview(listing, { rating: 5 })).toEqual({
      ok: false,
      error: "own_resource",
    });
    expect(await fileReport(listing, { reason: "SPAM" })).toEqual({
      ok: false,
      error: "own_resource",
    });
    expect(prisma.review.upsert).not.toHaveBeenCalled();
  });

  it("accepts a review from someone outside the organization", async () => {
    const viewer = viewerIn(OTHER_ORG_ID);
    getViewer.mockResolvedValue(viewer);

    expect(await submitReview(listing, { rating: 5 })).toEqual({ ok: true });
    expect(hasSettledPayment).toHaveBeenCalledWith("listing", listing.id, [
      OTHER_ORG_ID,
    ]);
    expect(prisma.review.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ authorId: viewer.id }),
      }),
    );
  });
});
