/** Starts (or reuses) a local pgvector container and applies all migrations to it. Needs Docker. */
import { execFileSync, execSync } from "child_process";

const NAME = "recruiting-swarm-billing-pg";
const URL = "postgresql://postgres:postgres@127.0.0.1:5544/recruiting";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();

async function main() {
  const exists = docker("ps", "-a", "--filter", `name=^${NAME}$`, "--format", "{{.Names}}") === NAME;
  if (exists) docker("start", NAME);
  else {
    docker(
      "run", "-d", "--name", NAME,
      "-e", "POSTGRES_PASSWORD=postgres", "-e", "POSTGRES_DB=recruiting",
      "-p", "127.0.0.1:5544:5432", "pgvector/pgvector:pg17",
    );
  }

  for (let i = 0; ; i++) {
    try {
      docker("exec", NAME, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "recruiting");
      break;
    } catch (err) {
      if (i >= 30) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: URL, DIRECT_URL: URL },
  });
  console.log(`[test-db] ready at ${URL}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
