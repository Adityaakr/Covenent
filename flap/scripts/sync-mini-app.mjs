#!/usr/bin/env node
// Writes the Covenant Mini App's chain and contract addresses from a deployment record, so the record is the Mini App's
// only configuration. From one record it writes, per package:
//   - the manifest's `walletChains` and `walletContracts`: every address with the reviewed signatures in
//     flap/mini-app/VaultABI.ts (the wallet policy Flap reviews);
//   - the `// <deployment>` block of Component.tsx: the same addresses as constants. Flap's checker accepts a contract
//     address only as a literal declared in the manifest, so the component cannot read them from the manifest.
//
//   node flap/scripts/sync-mini-app.mjs                                    # from contracts/deployments/97.json
//   node flap/scripts/sync-mini-app.mjs --deployment contracts/deployments/56.json
//   node flap/scripts/sync-mini-app.mjs --check                            # exit 1 if a file is out of date
//   node flap/scripts/sync-mini-app.mjs --render demo <dir>                # one package's four files, for packaging
//
//   production  slug covenant       flap/mini-app/manifest.json, flap/mini-app/Component.tsx (the pair launcherFactory,
//                                   vaultFactory)
//   demo        slug covenant-demo  flap/demo/mini-app.manifest.json; its Component.tsx is rendered at packaging with
//                                   the pair demoLauncherFactory, demoVaultFactory (only when the record names one)
// Identity fields (artifactId, slug, name, displayTitle, i18n) are kept from the existing manifests.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rel = (...p) => path.join(root, ...p);

const args = process.argv.slice(2);
const check = args.includes("--check");
const at = args.indexOf("--deployment");
const deploymentPath = at >= 0 ? path.resolve(args[at + 1] ?? "") : rel("contracts/deployments/97.json");

/** Most native value one Portal.newLauncher call may carry: the salt lock fee (0.005 BNB today) with headroom. */
export const PORTAL_MAX_VALUE_WEI = "10000000000000000"; // 0.01 BNB
/** Most BNB one contribute() call may carry from the Mini App. Commitments are uncapped on chain; repeat to add more. */
export const CONTRIBUTE_MAX_VALUE_WEI = "100000000000000000000"; // 100 BNB

/** The reviewed signatures: the plain-JSON object literal `signatures` in VaultABI.ts. */
export function readSignatures(file = rel("flap/mini-app/VaultABI.ts")) {
  const text = fs.readFileSync(file, "utf8");
  const m = /export const signatures = (\{[\s\S]*?\n\}) as const;/.exec(text);
  if (!m) throw new Error(`${file}: no plain-JSON "signatures" block`);
  return JSON.parse(m[1]);
}

/** Flap's tax token implementation (the Portal clones it with CREATE2), from the contracts' own constant. */
export function taxTokenImpl() {
  const text = fs.readFileSync(rel("contracts/src/launcher/IFlapPreflight.sol"), "utf8");
  const m = /address internal constant TAX_TOKEN_IMPL = (0x[0-9a-fA-F]{40});/.exec(text);
  if (!m) throw new Error("TAX_TOKEN_IMPL not found in IFlapPreflight.sol");
  return m[1];
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
function need(d, key) {
  const v = d[key];
  if (typeof v !== "string" || !ADDRESS.test(v) || /^0x0{40}$/i.test(v)) throw new Error(`deployment record has no ${key}`);
  return v;
}

export const PAIRS = {
  production: { launcherFactory: "launcherFactory", vaultFactory: "vaultFactory" },
  demo: { launcherFactory: "demoLauncherFactory", vaultFactory: "demoVaultFactory" },
};
export const MANIFESTS = { production: rel("flap/mini-app/manifest.json"), demo: rel("flap/demo/mini-app.manifest.json") };

/** The walletContracts of one launcher + vault factory pair. */
export function walletContracts(d, sig, pair) {
  const chainId = d.chainId;
  return [
    { id: "flap-portal", chainId, address: need(d, "portal"), allow: sig.portal.allow, read: sig.portal.read, maxValueWei: PORTAL_MAX_VALUE_WEI },
    { id: "covenant-lens", chainId, address: need(d, "lens"), read: sig.lens.read },
    {
      id: "launcher-factory", chainId, address: need(d, pair.launcherFactory), read: sig.launcherFactory.read,
      resolvedContracts: [{ id: "launcher", resolver: sig.launcher.resolver, allow: sig.launcher.allow, read: sig.launcher.read, maxValueWei: CONTRIBUTE_MAX_VALUE_WEI }],
    },
    {
      id: "vault-factory", chainId, address: need(d, pair.vaultFactory), read: sig.vaultFactory.read,
      resolvedContracts: [{ id: "vault", resolver: sig.vault.resolver, allow: sig.vault.allow, read: sig.vault.read }],
    },
    { id: "flap-tax-token", chainId, address: d.taxTokenImpl ?? taxTokenImpl(), read: sig.taxToken.read },
    { id: "erc8004-identity", chainId, address: need(d, "identityRegistry"), read: sig.identity.read },
  ];
}

const DEFAULTS = {
  production: { slug: "covenant", displayTitle: { en: "Covenant", zh: "Covenant 契约" } },
  demo: { slug: "covenant-demo", displayTitle: { en: "Covenant demo", zh: "Covenant 契约演示" } },
};

export function buildManifest(existing, d, sig, kind) {
  const pair = PAIRS[kind];
  const slug = existing?.slug ?? DEFAULTS[kind].slug;
  if (!existing?.artifactId) throw new Error(`no artifactId for ${slug}: scaffold it with the template's app:scaffold first`);
  return {
    schemaVersion: 2,
    mode: "mini-app",
    appModel: "standalone",
    slug,
    artifactId: existing.artifactId,
    name: existing.name ?? slug,
    displayTitle: existing.displayTitle ?? DEFAULTS[kind].displayTitle,
    match: { bindings: [] },
    i18n: existing.i18n ?? ["en", "zh", "ko"],
    walletChains: [d.chainId],
    walletContracts: walletContracts(d, sig, pair),
  };
}

/** The constants between `// <deployment>` and `// </deployment>` in Component.tsx, for one pair. */
export function deploymentBlock(d, kind) {
  const pair = PAIRS[kind];
  return [
    `const CHAIN_ID = ${d.chainId};`,
    `const PORTAL = "${need(d, "portal")}";`,
    `const LENS = "${need(d, "lens")}";`,
    `const LAUNCHER_FACTORY = "${need(d, pair.launcherFactory)}";`,
    `const VAULT_FACTORY = "${need(d, pair.vaultFactory)}";`,
    `const TAX_TOKEN_IMPL = "${d.taxTokenImpl ?? taxTokenImpl()}";`,
    `const IDENTITY_REGISTRY = "${need(d, "identityRegistry")}";`,
    `const PORTAL_MAX_VALUE_WEI = ${PORTAL_MAX_VALUE_WEI}n;`,
    `const CONTRIBUTE_MAX_VALUE_WEI = ${CONTRIBUTE_MAX_VALUE_WEI}n;`,
  ].join("\n");
}

const BLOCK = /(\/\/ <deployment>\n)[\s\S]*?(\n\/\/ <\/deployment>)/;

/** Component.tsx with its deployment block set to one pair. */
export function renderComponent(source, d, kind) {
  if (!BLOCK.test(source)) throw new Error("Component.tsx has no // <deployment> block");
  return source.replace(BLOCK, (_m, open, close) => open + deploymentBlock(d, kind) + close);
}

export function readDeployment(file = deploymentPath) {
  const d = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Number.isSafeInteger(d.chainId) || d.chainId <= 0) throw new Error(`${file}: no chainId`);
  return d;
}

export function kinds(d) {
  return d.demoLauncherFactory && d.demoVaultFactory ? ["production", "demo"] : ["production"];
}

/** The four files of one package: Component.tsx for its pair, VaultABI.ts, i18n.json and its manifest. */
export function renderPackage(d, kind, out) {
  const src = rel("flap/mini-app");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "Component.tsx"), renderComponent(fs.readFileSync(path.join(src, "Component.tsx"), "utf8"), d, kind));
  for (const f of ["VaultABI.ts", "i18n.json"]) fs.copyFileSync(path.join(src, f), path.join(out, f));
  fs.copyFileSync(MANIFESTS[kind], path.join(out, "manifest.json"));
}

function main() {
  const d = readDeployment();
  const r = args.indexOf("--render");
  if (r >= 0) {
    const kind = args[r + 1];
    const out = args[r + 2];
    if (!PAIRS[kind] || !out) throw new Error("--render production|demo <dir>");
    renderPackage(d, kind, path.resolve(out));
    return;
  }
  const sig = readSignatures();
  const targets = kinds(d).map((kind) => {
    const file = MANIFESTS[kind];
    const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    return [file, JSON.stringify(buildManifest(existing, d, sig, kind), null, 2) + "\n", existing ? fs.readFileSync(file, "utf8") : ""];
  });
  const componentFile = rel("flap/mini-app/Component.tsx");
  const component = fs.readFileSync(componentFile, "utf8");
  targets.push([componentFile, renderComponent(component, d, "production"), component]);
  let stale = 0;
  for (const [file, text, current] of targets) {
    if (text === current) continue;
    if (check) { console.error(`${path.relative(root, file)} is out of date: run node flap/scripts/sync-mini-app.mjs`); stale++; continue; }
    fs.writeFileSync(file, text);
    console.log(`wrote ${path.relative(root, file)} (chain ${d.chainId})`);
  }
  if (stale) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
