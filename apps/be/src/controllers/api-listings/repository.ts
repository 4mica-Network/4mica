import { type Prisma, prisma } from "@4mica/db";
import { SLUG_MAX_LENGTH } from "@4mica/rules";
import type { OwnerScope } from "@controllers/shared";
import {
  ACTIVE_TUNNELS,
  type ActiveTunnel,
  activeTunnelsOf,
} from "@controllers/tunnels/repository";
import { optionalAmountText } from "@utils/amount";
import type { ListApiListingsQuery } from "./schema";

export const API_LISTING_SELECT = {
  id: true,
  slug: true,
  name: true,
  summary: true,
  description: true,
  url: true,
  method: true,
  docsUrl: true,
  category: true,
  tags: true,
  priceLabel: true,
  visibility: true,
  publishedAt: true,
  walletId: true,
  network: true,
  payToAddress: true,
  assetAddress: true,
  priceAmount: true,
  priceCurrency: true,
  x402Endpoint: true,
  createdAt: true,
  updatedAt: true,
  tunnels: ACTIVE_TUNNELS,
} satisfies Prisma.ApiListingSelect;

type RawApiListing = Prisma.ApiListingGetPayload<{
  select: typeof API_LISTING_SELECT;
}>;

export type ApiListingRow = Omit<RawApiListing, "priceAmount" | "tunnels"> & {
  priceAmount: string | null;
  activeTunnels: ActiveTunnel[];
};

const toRow = ({ tunnels, ...row }: RawApiListing): ApiListingRow => ({
  ...row,
  priceAmount: optionalAmountText(row.priceAmount),
  activeTunnels: activeTunnelsOf(tunnels),
});

const escapeLike = (value: string): string =>
  value.replace(/[\\%_]/g, (match) => `\\${match}`);

const orderFor = (
  sort: ListApiListingsQuery["sort"],
): Prisma.ApiListingOrderByWithRelationInput[] => {
  switch (sort) {
    case "createdAt":
      return [{ createdAt: "asc" }, { id: "asc" }];
    case "updatedAt":
      return [{ updatedAt: "asc" }, { id: "asc" }];
    case "-updatedAt":
      return [{ updatedAt: "desc" }, { id: "desc" }];
    case "name":
      return [{ name: "asc" }, { id: "asc" }];
    case "-name":
      return [{ name: "desc" }, { id: "desc" }];
    default:
      return [{ createdAt: "desc" }, { id: "desc" }];
  }
};

const whereFor = (
  scope: OwnerScope,
  query: ListApiListingsQuery,
): Prisma.ApiListingWhereInput => {
  const where: Prisma.ApiListingWhereInput = { ...scope, deletedAt: null };

  if (query.visibility) {
    where.visibility = query.visibility;
  }
  if (query.network) {
    where.network = query.network;
  }

  if (query.q) {
    const needle = escapeLike(query.q);
    where.OR = [
      { name: { contains: needle, mode: "insensitive" } },
      { summary: { contains: needle, mode: "insensitive" } },
      { slug: { contains: needle, mode: "insensitive" } },
    ];
  }

  return where;
};

export const listApiListings = async (
  scope: OwnerScope,
  query: ListApiListingsQuery,
): Promise<{
  items: ApiListingRow[];
  total: number;
  page: number;
  limit: number;
}> => {
  const where = whereFor(scope, query);
  const skip = (query.page - 1) * query.limit;

  const [items, total] = await prisma.$transaction([
    prisma.apiListing.findMany({
      where,
      orderBy: orderFor(query.sort),
      skip,
      take: query.limit,
      select: API_LISTING_SELECT,
    }),
    prisma.apiListing.count({ where }),
  ]);

  return {
    items: items.map(toRow),
    total,
    page: query.page,
    limit: query.limit,
  };
};

export const getApiListing = async (
  scope: OwnerScope,
  id: string,
): Promise<ApiListingRow | null> => {
  const row = await prisma.apiListing.findFirst({
    where: { id, ...scope, deletedAt: null },
    select: API_LISTING_SELECT,
  });

  return row ? toRow(row) : null;
};

export const takenSlugs = async (scope: OwnerScope): Promise<Set<string>> => {
  const rows = await prisma.apiListing.findMany({
    where: { ...scope },
    select: { slug: true },
  });

  return new Set(rows.map((row) => row.slug));
};

export interface CreateApiListingData {
  slug: string;
  name: string;
  summary: string | null;
  description: string | null;
  url: string | null;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  docsUrl: string | null;
  category: string | null;
  tags: string[];
  priceLabel: string | null;
  visibility: "PRIVATE" | "UNLISTED" | "PUBLIC";
  publishedAt: Date | null;
  walletId: string | null;
  network: "BASE" | "BASE_SEPOLIA" | "ETHEREUM_SEPOLIA" | null;
  payToAddress: string | null;
  assetAddress: string | null;
  priceAmount: string | null;
  priceCurrency: string | null;
  x402Endpoint: string | null;
}

export const createApiListing = async (
  scope: OwnerScope,
  data: CreateApiListingData,
): Promise<ApiListingRow> => {
  const row = await prisma.apiListing.create({
    data: { ...scope, ...data },
    select: API_LISTING_SELECT,
  });

  return toRow(row);
};

export const updateApiListing = async (
  scope: OwnerScope,
  id: string,
  data: Prisma.ApiListingUpdateInput,
): Promise<ApiListingRow | null> => {
  const { count } = await prisma.apiListing.updateMany({
    where: { id, ...scope, deletedAt: null },
    data: data as Prisma.ApiListingUpdateManyMutationInput,
  });

  return count > 0 ? getApiListing(scope, id) : null;
};

export const softDeleteApiListing = async (
  scope: OwnerScope,
  id: string,
): Promise<boolean> => {
  const row = await prisma.apiListing.findFirst({
    where: { id, ...scope, deletedAt: null },
    select: { id: true, slug: true },
  });

  if (!row) {
    return false;
  }

  await prisma.apiListing.update({
    where: { id: row.id },
    data: {
      deletedAt: new Date(),
      slug: `${row.slug}-deleted-${row.id.slice(0, 8)}`.slice(
        0,
        SLUG_MAX_LENGTH,
      ),
    },
  });

  return true;
};

export const batchSoftDeleteApiListings = async (
  scope: OwnerScope,
  ids: string[],
): Promise<{ deleted: string[]; notFound: string[] }> => {
  const owned = await prisma.apiListing.findMany({
    where: { id: { in: ids }, ...scope, deletedAt: null },
    select: { id: true, slug: true },
  });

  const now = new Date();
  for (const row of owned) {
    await prisma.apiListing.update({
      where: { id: row.id },
      data: {
        deletedAt: now,
        slug: `${row.slug}-deleted-${row.id.slice(0, 8)}`.slice(
          0,
          SLUG_MAX_LENGTH,
        ),
      },
    });
  }

  const deleted = owned.map((row) => row.id);
  const deletedSet = new Set(deleted);

  return { deleted, notFound: ids.filter((id) => !deletedSet.has(id)) };
};
