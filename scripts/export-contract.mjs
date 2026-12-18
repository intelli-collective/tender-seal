import { mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const artifactPath = new URL(
  "artifacts/contracts/TenderEscrow.sol/TenderEscrow.json",
  root,
);
const output = new URL("apps/web/generated/", root);
const { abi, bytecode } = JSON.parse(await readFile(artifactPath, "utf8"));

await mkdir(output, { recursive: true });
await writeFile(
  new URL("tender-escrow.ts", output),
  `export const tenderAbi = ${JSON.stringify(abi, null, 2)} as const;\nexport const tenderBytecode = ${JSON.stringify(bytecode)} as const;\n`,
);
