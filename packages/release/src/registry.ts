import { distName, type Target } from "./targets.ts";

// crates.io refuses requests without a User-Agent that says who is calling.
const USER_AGENT = "4mica-release (https://github.com/4mica-Network/4mica)";

const exists = (url: string, response: Response): boolean => {
  if (response.ok) return true;
  if (response.status === 404) return false;
  throw new Error(`${url} answered ${response.status}`);
};

const ghcrToken = async (
  repository: string,
  fetcher: typeof fetch,
  githubToken?: string,
): Promise<string> => {
  const url = `https://ghcr.io/token?scope=repository:${repository}:pull`;
  const headers: Record<string, string> = {};
  if (githubToken) {
    headers.Authorization = `Basic ${Buffer.from(`x:${githubToken}`).toString("base64")}`;
  }
  const response = await fetcher(url, { headers });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const { token } = (await response.json()) as { token: string };
  return token;
};

/** Whether `version` of `target` is already on its registry. */
export const isPublished = async (
  target: Target,
  version: string,
  fetcher: typeof fetch = fetch,
  githubToken?: string,
): Promise<boolean> => {
  const name = distName(target);
  switch (target.registry) {
    case "npm": {
      const url = `https://registry.npmjs.org/${name.replace("/", "%2f")}/${version}`;
      return exists(url, await fetcher(url));
    }
    case "pypi": {
      const url = `https://pypi.org/pypi/${name}/${version}/json`;
      return exists(url, await fetcher(url));
    }
    case "crates": {
      const url = `https://crates.io/api/v1/crates/${name}/${version}`;
      return exists(
        url,
        await fetcher(url, { headers: { "User-Agent": USER_AGENT } }),
      );
    }
    case "ghcr": {
      const url = `https://ghcr.io/v2/${name}/manifests/${version}`;
      const token = await ghcrToken(name, fetcher, githubToken);
      return exists(
        url,
        await fetcher(url, {
          method: "HEAD",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: [
              "application/vnd.oci.image.index.v1+json",
              "application/vnd.oci.image.manifest.v1+json",
              "application/vnd.docker.distribution.manifest.list.v2+json",
              "application/vnd.docker.distribution.manifest.v2+json",
            ].join(", "),
          },
        }),
      );
    }
  }
};
