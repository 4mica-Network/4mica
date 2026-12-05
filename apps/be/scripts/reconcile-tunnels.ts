import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

loadEnv({
  path: fileURLToPath(new URL("../.env", import.meta.url)),
  quiet: true,
});
loadEnv({ quiet: true });

const { disconnect } = await import("@4mica/db");
const { abandonedCleanups, requeueAbandonedCleanups } = await import(
  "@controllers/tunnels/repository"
);
const { reconcileProvider } = await import("@controllers/tunnels/lifecycle");

const apply = process.argv.includes("--apply");
const orphans = process.argv.includes("--orphans");
const only = process.argv
  .filter((arg) => arg.startsWith("--id="))
  .map((arg) => arg.slice("--id=".length));

try {
  if (orphans) {
    const report = await reconcileProvider({ apply });
    if (!report) {
      console.log("NGROK_API_KEY is unset; nothing to reconcile.");
    } else {
      for (const line of report.orphaned) {
        console.log(line);
      }
      console.log(
        `${report.owned} 4mica resource(s) at ngrok; ${report.orphaned.length} left by finished tunnels; ${report.skipped} skipped (live, still cleaning up, or not this deployment's)${apply ? `; released ${report.released}, failed ${report.failed}, deferred ${report.deferred}` : "; dry run, re-run with --apply to release them"}.`,
      );
    }
  }
  const rows = (await abandonedCleanups()).filter(
    (row) => only.length === 0 || only.includes(row.id),
  );
  if (rows.length === 0) {
    console.log("No abandoned tunnel cleanups.");
  } else {
    console.table(
      rows.map((row) => ({
        tunnel: row.id,
        owner: row.ownerId,
        domain: row.domain,
        credential: row.providerCredentialId,
        reservedDomain: row.providerDomainId,
        attempts: row.cleanupAttempts,
        abandonedAt: row.cleanupAbandonedAt?.toISOString(),
        lastError: row.lastError,
      })),
    );
  }
  if (apply && rows.length > 0) {
    const requeued = await requeueAbandonedCleanups(
      new Date(),
      rows.map((row) => row.id),
    );
    console.log(
      `Requeued ${requeued} cleanup(s); the sweeper retries them with a fresh attempt budget.`,
    );
  } else if (rows.length > 0) {
    console.log("Dry run. Re-run with --apply to requeue these cleanups.");
  }
} finally {
  await disconnect();
}
